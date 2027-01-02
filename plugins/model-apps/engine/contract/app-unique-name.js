'use strict';
// The app module's uniquename, as the build names the app it creates and finds (host/sdk-build.js re-exports it), the teardown
// resolves it, and the standalone entries name the app's managed binding store (host/managed-standalone-fence.js). One rule in one
// place: a store is named by this name (managed-bindings.js storeFileName), so an entry that derived it any other way would look
// for another file and read a build's debt as none.
//
// A DOWNLOADED/edit spec carries the app's REAL, immutable uniquename in `spec.app.uniqueName` - return it VERBATIM so the build's
// existing-app lookup (findArtifact) AND teardown resolve the SAME deployed app even after a display-name RENAME. A Dataverse
// appmodule uniquename never changes once created, so deriving it from the MUTABLE display name would miss the existing app on a
// rebuild and create a second one under the new name (the service refuses only a second app of the SAME unique name). An AUTHORED create-fresh spec has no `app.uniqueName`, so derive it deterministically from the
// publisher prefix + display name - the exact rule the builder creates with:
//   { solution: { publisherPrefix: 'contoso' }, app: { name: 'Stable Ids' } }  ->  'contoso_stableids'
// The longest unique name an app can have, the publisher prefix included. Live-verified: 40 characters make an app, and 41 are refused with HTTP 400, code
// 0x80050135 and no words. The column's own definition says 100, and Microsoft Learn repeats that:
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule
const APP_UNIQUE_NAME_MAX = 40;

function appUniqueName(spec) {
  if (spec.app && spec.app.uniqueName) return String(spec.app.uniqueName);
  const sol = spec.solution;
  return `${sol.publisherPrefix}_${spec.app.name}`.replace(/[^a-z0-9_]/gi, '').toLowerCase();
}

// The parts of an App Spec its app is built from that this one does not have, by name: 'solution', 'app', or both. A spec without one is refused
// by the spec validation, always; this is asked where the app has to be named BEFORE that validation runs (its lease, its records), so that such
// a spec gets the validation's refusal and not a TypeError from the rule above. Absent and null are the same; a spec that is no object has neither.
function missingAppParts(spec) {
  return ['solution', 'app'].filter((part) => !spec || spec[part] === undefined || spec[part] === null);
}

module.exports = { appUniqueName, missingAppParts, APP_UNIQUE_NAME_MAX };
