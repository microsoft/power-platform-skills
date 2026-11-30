'use strict';
// The views a NATIVE operation may declare (its descriptor's `views`), as '<group>.<member>' — what native-views.js openNative can
// hand a run. A run is handed exactly the members its descriptor declares and nothing else, so what an operation can reach across
// the engine's ports is read off its descriptor, and the crossings ledger (scripts/tests/helpers/architecture.js) holds each
// operation to that list.
//
//   session.read      run its reads in the session root (gates/session-root.js), bound to the host's app selection;
//   prior.capture     the earlier app-spec.json, captured once through the sources port (read/prior-snapshot.js);
//   staging.open      a staging publication over the staging port (read/staging-publish.js);
//   compiler.offered  whether the host offers the page compiler a read may need;
//   compiler.ensure   load it, once, only when a read needs it;
//   compiler.parser   the loaded compiler;
//   records.list      list the page-ownership records a build kept (contract/page-ownership-names.js), READ-ONLY and only while
//                     its session.read runs: no other prefix, no lease, no write (native-views.js);
//   records.read      read one of them by its exact record name, under the same terms;
//   managed.offered   whether the run's read session was made for the explicit managed download's restore (a local host's only);
//   managed.restore   the host's restore, run inside that session over its reads.

const NATIVE_VIEWS = Object.freeze([
  'session.read',
  'prior.capture',
  'staging.open',
  'compiler.offered',
  'compiler.ensure',
  'compiler.parser',
  'records.list',
  'records.read',
  'managed.offered',
  'managed.restore',
]);

/**
 * The problem with a descriptor's `views`, or null: a native operation lists at least one known view, each once; any other lists none.
 * @param {{ native?: boolean, views?: unknown }} op
 * @returns {string | null}
 */
function viewsProblem(op) {
  if (op.native !== true) return op.views === undefined ? null : 'only a native operation declares views';
  const { views } = op;
  if (!Array.isArray(views) || views.length === 0) return 'a native operation must declare the views it uses';
  const unknown = views.find((view) => typeof view !== 'string' || !NATIVE_VIEWS.includes(view));
  if (unknown !== undefined) return `views names ${JSON.stringify(unknown)}, which the engine does not hand an operation`;
  if (new Set(views).size !== views.length) return 'views names one view twice';
  return null;
}

module.exports = { NATIVE_VIEWS, viewsProblem };
