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
//            set; `replay/theme` is every theme replay — a prefix ends at a `/`, `.` or `-`);
//   status   `seen`: the target's spelling is a read of today's recordings in its `where` (recording-compare.test.js checks it, so the
//            spelling is grounded, not guessed); `to confirm at the switch`: the spelling could not be confirmed from any recording
//            stored today, so the first comparison against the newer bundle must show the exact read before the class is trusted;
//   why      what in the newer bundle sends it.
// Every class starts from the reads the newer bundle is known to add. A class wider than the read it covers hides real differences:
// narrow a class (or move it to `seen`) when the newer bundle's recordings show the exact read.

const ANYWHERE = Object.freeze(['route', 'download', 'replay', 'teardown-plan']);
// The recordings that push to the environment: a route build, and the build, edit and rebuild replays. A class for a read the newer
// bundle adds on that path excuses it nowhere else (not in a data, verify, download, theme or teardown recording).
const PUSHES = Object.freeze(['route/build', 'replay/build', 'replay/edit', 'replay/rebuild']);
// The recordings that delete what a push made: route and replay teardowns.
const TEARDOWNS = Object.freeze(['route/teardown', 'replay/teardown']);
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
    target: /^GET \/(webresourceset|systemforms|savedqueries|savedqueryvisualizations|sitemaps|appmodules|appactions)\(<id>\)\?\$select=[A-Za-z_,]+$/,
    where: PUSHES,
    status: TO_CONFIRM,
    why: 'after a publish the newer bundle reads the row, its content and the row again before the next push or delete',
  },
  {
    name: 'provisioned-languages-call',
    kind: 'read',
    change: 'added',
    target: /^GET \/RetrieveProvisionedLanguages\(\)$/,
    where: Object.freeze(['route', 'replay']),
    status: SEEN,
    why: 'the newer bundle spells the function as a call, with its parentheses',
  },
  {
    name: 'provisioned-languages-bare',
    kind: 'read',
    change: 'removed',
    target: /^GET \/RetrieveProvisionedLanguages$/,
    where: Object.freeze(['route', 'replay']),
    status: SEEN,
    why: 'the older spelling, without parentheses, that the call replaces',
  },
  {
    name: 'custom-api-labels',
    kind: 'read',
    change: 'added',
    // The function's documented spelling, for a custom API's display name or description only (not a table's or a column's label):
    //   GET /RetrieveLocLabels(EntityMoniker=@p1,AttributeName=@p2,IncludeUnpublished=@p3)?@p1={'@odata.id':'customapis(<id>)'}&@p2='displayname'&@p3=true
    // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveloclabels
    target: /^GET \/RetrieveLocLabels\(EntityMoniker=@\w+,AttributeName=@\w+,IncludeUnpublished=@\w+\)\?(?=[^]*["']@odata\.id["']:\s*["']customapis\(<id>\)["'])(?=[^]*=["'](?:displayname|description)["'])[^/]*$/,
    where: PUSHES,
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
    // One role read by id, selecting plain columns only (no expand, no filter).
    target: /^GET \/roles\(<id>\)\?\$select=[A-Za-z_,]*_modifiedby_value[A-Za-z_,]*$/,
    where: Object.freeze([...PUSHES, ...TEARDOWNS]),
    status: TO_CONFIRM,
    why: 'the newer bundle reads who last changed a role before it changes or deletes it',
  },
  {
    name: 'process-flow-state',
    kind: 'widened-select',
    columns: Object.freeze(['statecode', 'uniquename']),
    // Today's business process flow lookup only (category 4, by name and table), not a business rule's (category 2) or a flow by id.
    target: /^GET \/workflows\?\$select=[^&]+&\$filter=category eq 4 and type eq 1 and businessprocesstype eq 0 and name eq '[^']*' and primaryentity eq '[^']*'$/,
    where: PUSHES,
    status: TO_CONFIRM,
    why: 'the newer bundle\'s business process flow reconcile reads the flow\'s state and unique name',
  },
  {
    name: 'process-flow-table',
    kind: 'widened-select',
    columns: Object.freeze(['IsBPFEntity']),
    // A table's own definition (one table by key, or the list), never a sub-resource such as its attributes.
    target: /^GET \/EntityDefinitions(\([^)/]*\))?\?\$select=[^&]+(&\$filter=[^&]*)?$/,
    where: PUSHES,
    status: TO_CONFIRM,
    why: 'the newer bundle\'s business process flow reconcile asks whether a table is a flow\'s own table',
  },
  {
    name: 'solution-membership',
    kind: 'read',
    change: 'added',
    // Today's spelling of a membership read (which solutions hold a component); whether the newer bundle's added reads use it is open.
    target: /^GET \/solutioncomponents\?\$select=_solutionid_value&\$filter=objectid eq <id>$/,
    where: PUSHES,
    status: TO_CONFIRM,
    why: 'the newer bundle reads solution membership before it pushes an environment variable, a custom API or field security',
  },
  {
    name: 'attribute-type-read',
    kind: 'read',
    change: 'either',
    target: /^GET \/EntityDefinitions\(LogicalName='[^']+'\)\/Attributes\/Microsoft\.Dynamics\.CRM\.[A-Za-z]+AttributeMetadata\?\$select=/,
    // Downloads only: the download set, and the download and theme replays (a theme replay downloads).
    where: Object.freeze(['download', 'replay/download', 'replay/theme']),
    status: SEEN,
    why: 'a download reads each table\'s attributes per attribute type; the newer bundle sends a different set of those reads',
  },
].map((entry) => Object.freeze(entry)));

module.exports = { READ_CLASSES, SEEN, TO_CONFIRM };
