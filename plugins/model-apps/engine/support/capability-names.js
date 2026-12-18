'use strict';
// The capabilities a need or an offer can name, and every capability a native refusal may name, as data alone. An engine hands the
// second list to its safe projector when it is built (create-with-profile.js) without loading the requirements' storage, staging and
// records tables (ports/requirements.js) or native-views.js, which loads the native transport, gates and ports: those load when a
// native operation is first admitted, so an engine that runs no native operation never loads them.

// The capabilities of ports/requirements.js. `staging` is the local sink app.read writes into under `local` (ports/staging.js).
const CAPABILITY_NAMES = Object.freeze([
  'sources', 'sdk', 'http', 'credentials', 'clock', 'entropy', 'storage', 'records', 'compiler', 'authority', 'staging',
]);
// The views every native run needs that no requirement names as a capability.
const RUN_VIEWS = Object.freeze(['cancel', 'url']);
// What a native refusal names when the host's invocation does not say which app the run is for.
const SELECTION = 'selection';
// Every capability a native refusal may name: the requirements' capabilities, the run views and the selection.
const NATIVE_CAPABILITY_NAMES = Object.freeze([...CAPABILITY_NAMES, ...RUN_VIEWS, SELECTION]);

module.exports = { CAPABILITY_NAMES, RUN_VIEWS, SELECTION, NATIVE_CAPABILITY_NAMES };
