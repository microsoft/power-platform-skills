'use strict';
// The reads a newer SDK bundle may add to (or drop from) a recording without that being a behaviour change of the plugin: the committed
// list the recording comparison (recording-compare.js) holds every added or removed READ to. A write is never listed here — writes must
// be equal in order, body and headers, whatever the bundle.
//
// Each class names:
//   target   a RegExp over the read as the comparison prints it for matching: `GET <path below the Web API root>?<query>`, the query
//            percent-decoded and every id (a minted label, a masked `<id>`, a fixture GUID) written `<id>` — e.g.
//              GET /systemforms(<id>)?$select=formid
//            so one class covers every recording set, whichever way the set spells its ids and encodes its query;
//   kind     `read`: a whole read added or removed (`change` says which way it may go: added, removed or either);
//            `widened-select`: an existing read whose $select gains `columns` — a removed read paired with an added one that is the
//            same request with those columns added to its $select, and nothing else different;
//   where    the recordings it may appear in, as prefixes of `<set>/<scenario>` (`route/build` is every build recording of the route
//            set; `replay` is every schedule replay);
//   status   `seen`: the target's spelling is a read of today's recordings in its `where` (recording-compare.test.js checks it, so the
//            spelling is grounded, not guessed); `to confirm at the switch`: the spelling could not be confirmed from any recording
//            stored today, so the first comparison against the newer bundle must show the exact read before the class is trusted;
//   why      what in the newer bundle sends it.
// Every class starts from the reads the newer bundle is known to add. A class wider than the read it covers hides real differences:
// narrow a class (or move it to `seen`) when the newer bundle's recordings show the exact read.

const ANYWHERE = Object.freeze(['route', 'download', 'replay', 'teardown-plan']);
const BUILD_ROUTES = Object.freeze(['route', 'replay']);
const SEEN = 'seen';
const TO_CONFIRM = 'to confirm at the switch';

const READ_CLASSES = Object.freeze([
  {
    name: 'form-row-probe',
    kind: 'read',
    change: 'added',
    target: /^GET \/systemforms\(<id>\)\?\$select=formid$/,
    where: ANYWHERE,
    status: SEEN,
    why: 'the newer bundle checks a form or dashboard row still exists before and after it fetches or saves one',
  },
  {
    name: 'post-publish-proof',
    kind: 'read',
    change: 'added',
    // Row, content, row: one row read by id with a plain $select, of the kinds a publish proves. Wider than any one read on purpose
    // until the newer bundle's recordings show which kinds and columns it reads.
    target: /^GET \/(webresourceset|systemforms|savedqueries|savedqueryvisualizations|sitemaps|appmodules|appactions)\(<id>\)\?\$select=[^&]+$/,
    where: BUILD_ROUTES,
    status: TO_CONFIRM,
    why: 'after a publish the newer bundle reads the row, its content and the row again before the next push or delete',
  },
  {
    name: 'provisioned-languages-call',
    kind: 'read',
    change: 'added',
    target: /^GET \/RetrieveProvisionedLanguages\(\)$/,
    where: BUILD_ROUTES,
    status: SEEN,
    why: 'the newer bundle spells the function as a call, with its parentheses',
  },
  {
    name: 'provisioned-languages-bare',
    kind: 'read',
    change: 'removed',
    target: /^GET \/RetrieveProvisionedLanguages$/,
    where: BUILD_ROUTES,
    status: SEEN,
    why: 'the older spelling, without parentheses, that the call replaces',
  },
  {
    name: 'custom-api-labels',
    kind: 'read',
    change: 'added',
    target: /^GET \/RetrieveLocLabels\(/,
    where: BUILD_ROUTES,
    status: TO_CONFIRM,
    why: 'the newer bundle reads a custom API\'s localized labels',
  },
  {
    name: 'organization-language',
    kind: 'read',
    change: 'added',
    target: /^GET \/organizations\?\$select=languagecode(&\$top=1)?$/,
    where: ANYWHERE,
    status: SEEN,
    why: 'the newer bundle asks the organization\'s base language once for a cached column label that carries none',
  },
  {
    name: 'caller-identity',
    kind: 'read',
    change: 'added',
    target: /^GET \/WhoAmI(\(\))?$/,
    where: ANYWHERE,
    status: SEEN,
    why: 'the newer bundle asks who is signed in before it decides whether a row was last changed by someone else',
  },
  {
    name: 'role-last-modified-by',
    kind: 'read',
    change: 'added',
    target: /^GET \/roles(\(<id>\))?\?\$select=[^&]*_modifiedby_value/,
    where: BUILD_ROUTES,
    status: TO_CONFIRM,
    why: 'the newer bundle reads who last changed a role before it changes or deletes it',
  },
  {
    name: 'process-flow-state',
    kind: 'widened-select',
    columns: Object.freeze(['statecode', 'uniquename']),
    target: /^GET \/workflows\?\$select=/,
    where: BUILD_ROUTES,
    status: TO_CONFIRM,
    why: 'the newer bundle\'s business process flow reconcile reads the flow\'s state and unique name',
  },
  {
    name: 'process-flow-table',
    kind: 'widened-select',
    columns: Object.freeze(['IsBPFEntity']),
    target: /^GET \/EntityDefinitions(\(.*\))?\?\$select=/,
    where: BUILD_ROUTES,
    status: TO_CONFIRM,
    why: 'the newer bundle\'s business process flow reconcile asks whether a table is a flow\'s own table',
  },
  {
    name: 'solution-membership',
    kind: 'read',
    change: 'added',
    // Today's spelling of a membership read (which solutions hold a component); whether the newer bundle's added reads use it is open.
    target: /^GET \/solutioncomponents\?\$select=_solutionid_value&\$filter=objectid eq <id>$/,
    where: BUILD_ROUTES,
    status: TO_CONFIRM,
    why: 'the newer bundle reads solution membership before it pushes an environment variable, a custom API or field security',
  },
  {
    name: 'attribute-type-read',
    kind: 'read',
    change: 'either',
    target: /^GET \/EntityDefinitions\(LogicalName='[^']+'\)\/Attributes\/Microsoft\.Dynamics\.CRM\.[A-Za-z]+AttributeMetadata\?\$select=/,
    where: Object.freeze(['download', 'replay']),
    status: SEEN,
    why: 'a download reads each table\'s attributes per attribute type; the newer bundle sends a different set of those reads',
  },
].map((entry) => Object.freeze(entry)));

module.exports = { READ_CLASSES, SEEN, TO_CONFIRM };
