'use strict';
// The constants and input rules operation descriptors read when the engine is created (in their input and result schemas, and in the
// checks admission runs), kept apart from the implementation modules that also use them. A descriptor that imported one of these from
// its implementation module made every engine creation, and `modelapps.js --describe`, evaluate that implementation and whatever it
// requires before any operation ran (scripts/tests/engine-lazy-operations.test.js guards it). Each implementation module re-exports
// what moved here, the same objects, so its other callers are unchanged.
// Pure: no I/O, nothing of the process, no require.

// A generative page's id, and its app's id: a 36-character hyphenated GUID in either case (read/genpage-view.js; page.sharedCheck).
const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

// A table logical name as Dataverse writes one: lower case, a letter or an underscore first. The reader holds a name to the same rule
// (features/tables/lookup-tables.js; table.lookupMetadata).
const TABLE_LOGICAL_NAME = /^[a-z_][a-z0-9_]*$/;

// A connector question (features/app/connector-request.js; connector.describe): its forms and where its answer came from.
const FORMS = Object.freeze(['operations', 'operation', 'table']);
const SOURCES = Object.freeze(['sdk', 'pac']);
// A connection id as the plugin meets them — 32 hex digits, a GUID, `shared-<connector>-<guid>` or a full resource path — and nothing a
// command line would read as more than one value.
const CONNECTION_ID = /^[A-Za-z0-9/][A-Za-z0-9_./:@-]{0,299}$/;
// A value that is text to be passed on as one argument: not empty, not a flag (pac would read a leading dash as an option), no control
// characters (a line break ends a command) and not unreasonably long.
function plainValue(value, max) {
  return typeof value === 'string' && value.trim() !== '' && value.length <= max && !value.startsWith('-') && !/[\u0000-\u001f\u007f]/.test(value);
}

// A generative page in a solution (features/pages/solution.js; solution.addPage): the table a page is a row of, and
// AddRequiredComponents for a page: true, so its file rows come with it.
const UXAGENTPROJECT_LOGICAL_NAME = 'uxagentproject';
const PAGE_ADD_REQUIRED_COMPONENTS = true;

module.exports = {
  GUID_RE,
  TABLE_LOGICAL_NAME,
  FORMS,
  SOURCES,
  CONNECTION_ID,
  plainValue,
  UXAGENTPROJECT_LOGICAL_NAME,
  PAGE_ADD_REQUIRED_COMPONENTS,
};
