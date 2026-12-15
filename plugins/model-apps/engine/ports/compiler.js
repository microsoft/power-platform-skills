'use strict';
// The `compiler` port: the page compiler (the SDK's compilation loads a pinned TypeScript 5.8.x script), loaded lazily.
//
// `identity` is available WITHOUT evaluating anything: { name, version, sha256 } — the host hashed the exact locked bytes before
// it would evaluate them, and that hash enters an approval for work that compiles. `load()` resolves the compiler, evaluating those
// same bytes; it is called only for an actual consumer (compiling a page, or parsing an ambiguous page navigation while reading an
// app), never to plan an operation that needs neither.

const { PORT_PROBLEMS, problem, portObject, takeMethod, readMember, ownData, isSha256Hex, taking, takingPort } = require('./shape.js');

/**
 * @typedef {{ name: 'typescript', version: string, sha256: string }} CompilerIdentity
 * @typedef {{ identity: CompilerIdentity, load(): Promise<unknown> }} CompilerPort
 */

// The compiler the SDK's page compilation is written against: TypeScript, on its 5.8 line. Another name or another line is a
// different compiler, whose output nobody has checked, so the identity names exactly this one (any 5.8 patch).
const PINNED_COMPILER = Object.freeze({ name: 'typescript', version: /^5\.8\.\d+$/ });

function readIdentity(value, at, problems) {
  const fields = ownData(value, at, problems, { allowed: ['name', 'version', 'sha256'], required: ['name', 'version', 'sha256'] });
  if (!fields) return null;
  if ('name' in fields && fields.name !== PINNED_COMPILER.name) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.name`));
  if ('version' in fields && !(typeof fields.version === 'string' && PINNED_COMPILER.version.test(fields.version))) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.version`));
  if ('sha256' in fields && !isSha256Hex(fields.sha256)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.sha256`));
  return Object.freeze({ name: fields.name, version: fields.version, sha256: fields.sha256 });
}

/**
 * Take a compiler identity: { name: 'typescript', version: '5.8.<patch>', sha256 }.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<CompilerIdentity> | null }>}
 */
function takeCompilerIdentity(value, at = 'identity') {
  return taking(at, (problems) => readIdentity(value, at, problems));
}

/** Check a compiler identity. */
const checkCompilerIdentity = (value, at = 'identity') => takeCompilerIdentity(value, at).problems;

/**
 * Take a `compiler` port: `load` bound once, and the identity copied, read without calling anything.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<CompilerPort> | null }>}
 */
function takeCompiler(port) {
  return takingPort('compiler', (problems) => {
    if (!portObject(port, 'compiler', problems)) return null;
    const load = takeMethod(port, 'load', 'compiler', problems);
    const identity = readMember(port, 'identity', 'compiler', problems);
    if (identity.unreadable) return null;
    if (!identity.present) {
      problems.push(problem(PORT_PROBLEMS.MISSING, 'compiler.identity'));
      return null;
    }
    return Object.freeze({ identity: readIdentity(identity.value, 'compiler.identity', problems), load });
  });
}

/** Check a `compiler` port's shape. */
const checkCompiler = (port) => takeCompiler(port).problems;

module.exports = { PINNED_COMPILER, checkCompiler, takeCompiler, checkCompilerIdentity, takeCompilerIdentity };
