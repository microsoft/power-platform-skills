'use strict';
// Recorded routes and participating fake declarations are checked against the fixture, documented bindings, and successful fixture
// creates. Explicit exceptions are reported separately, not proved. Parse what the runs dispatched, including batch subrequests,
// so agreement between product code and a fake on an unverified spelling is not enough to pass.
//
// The recorded forms it reads (the recordings under engine/recordings and the stock command-line fixture):
//   route oracle, one JSON event a line:   {"ev":"send","method":"GET","url":"https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI",...,
//                                            "body":{"text":"--batch_x\r\n...\r\nGET https://.../api/data/v9.0/roles(<id>) HTTP/1.1\r\n..."}}
//   schedule replay, a path under the API root, its query as sent (it may hold spaces), a hash, and what the line adds after it:
//                                           s3 GET /roles?$select=roleid,name&$filter=name eq 'Basic User' #8fbdda9fb92e
//                                           s42 POST /CreateCustomerRelationships #718cb9ec7d6d solution=ContosoKitchen
//                                           41 a1 POST /CreateCustomerRelationships #718cb9ec7d6d o1
//   a lifecycle trail (golden/lifecycle-trail.<phase>.txt), a count, a path under the API root, an optional 8-hex body hash and the
//   status; each `$batch` child on its own line below its parent, indented, after `>`, with or without a hash:
//                                             12x GET /roles?$select=roleid&$filter=name eq 'Basic User' -> 200
//                                             1x POST /$batch -> 200
//                                                 > POST /EntityDefinitions(LogicalName='contoso_project')/Attributes #17143fc8
//                                                  > DELETE /appactions(<id>)
//   a published-request list (golden/teardown-published-requests*.txt), a method then a path under the API root at a line's start;
//   a `$batch` lists its children after it, in brackets, separated by ", ":
//                                           GET /webresourceset?$select=content&$filter=name eq 'contoso_probe_pagemanifest'&$top=1
//                                           POST /$batch [DELETE /appmodules(<id>), DELETE /sitemaps(<id>)]
//   everything else, a method then an absolute or root-relative URL:
//                                           "GET https://contoso.crm.dynamics.com/api/data/v9.2/WhoAmI [h1]"
//                                           "GET /api/data/v9.2/EntityDefinitions?$select=LogicalName%2CPrivileges"
// Only Dataverse Web API routes are checked: a URL without `/api/data/v9.<n>/` (the environment-management and connections APIs) is
// another service's; the schedule replay, the trails and the published-request lists record only Web API paths.
//
// Each participating fake gates dispatch on an exact first-resource declaration before matching its route patterns.
// `declarationProblem` checks the declarations consumed by dispatch against the fixture, not the fake's source text.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors
const fs = require('node:fs');
const path = require('node:path');

const METHOD = '(GET|POST|PATCH|PUT|DELETE)';
const API_ROOT = /^(?:https?:\/\/[^/\s]+)?\/api\/data\/(v9\.\d+)(\/.*)$/;
const SCHEDULE_LINE = new RegExp(`^(?:s\\d+|\\d+ a\\d+) ${METHOD} (\\/.*?) #(?:-|[0-9a-f]{12})(?: .*)?$`, 'gm');
const BATCH_LINE = new RegExp(`^${METHOD} (\\S+) HTTP\\/1\\.1\\r?$`, 'gm');
const URL_AFTER_METHOD = new RegExp(`\\b${METHOD} ((?:https?:\\/\\/[^/\\s"\\\\]+)?\\/api\\/data\\/v9\\.\\d+\\/[^\\s"\\\\]*)`, 'g');
const TRAIL_PARENT = new RegExp(`^ +\\d+x ${METHOD} (\\/\\S.*?)(?: #[0-9a-f]{8})? -> \\S+\\s*$`);
const TRAIL_CHILD = new RegExp(`^ +> ${METHOD} (\\/\\S.*?)(?: #[0-9a-f]{8})?\\s*$`);
const LISTED = new RegExp(`^${METHOD} (\\/\\S.*?)(?: \\[(.*)\\])?\\s*$`);
const LISTED_CHILD = new RegExp(`^${METHOD} (\\/\\S.*)$`);
const LISTED_SPLIT = /, (?=(?:GET|POST|PATCH|PUT|DELETE) \/)/;
// Every lookup into the fixture is by its OWN keys: `names.entitySets.constructor` is a function every object inherits, not a set.
const own = (map, key) => map != null && Object.prototype.hasOwnProperty.call(map, key);

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(at, files);
    else if (entry.isFile()) files.push(at);
  }
  return files;
}

// The part of a Web API URL under the API root (`/roles(<id>)?$select=name`), or null for another service's URL; and its version
// (`v9.2`), or null for a form that records the path alone (the schedule replay, the trails, the published-request lists).
function underRoot(url) {
  const match = API_ROOT.exec(url);
  return match ? match[2] : null;
}
function versionOf(url) {
  const match = API_ROOT.exec(url);
  return match ? match[1] : null;
}

// Every Web API route one recorded file dispatched, one per send (a batch's subrequests each their own): { method, route, version,
// where }. `route` is the path under the API root with its query; `version` the API version the URL named, null when the form has none.
function routesOfText(text, name) {
  const out = [];
  const add = (method, route, where, version = null) => { if (route) out.push({ method, route, version, where: `${name}${where}` }); };
  const batch = (body, where) => {
    for (const m of body.matchAll(BATCH_LINE)) add(m[1], underRoot(m[2]), `${where} (batch subrequest)`, versionOf(m[2]));
  };
  if (name.endsWith('.jsonl')) {
    text.split('\n').forEach((line, at) => {
      if (!line.startsWith('{"ev":"send"')) return;
      const ev = JSON.parse(line);
      add(ev.method, underRoot(ev.url), `:${at + 1}`, versionOf(ev.url));
      if (ev.body && typeof ev.body.text === 'string') batch(ev.body.text, `:${at + 1}`);
    });
  } else if (/(^|\/)lifecycle-trail\.[^/]+\.txt$/.test(name)) {
    text.split('\n').forEach((line, at) => {
      const parent = TRAIL_PARENT.exec(line);
      const child = parent ? null : TRAIL_CHILD.exec(line);
      if (parent) add(parent[1], parent[2], `:${at + 1}`);
      else if (child) add(child[1], child[2], `:${at + 1} (batch subrequest)`);
    });
  } else if (/(^|\/)teardown-published-requests[^/]*\.txt$/.test(name)) {
    text.split('\n').forEach((line, at) => {
      const listed = LISTED.exec(line);
      if (!listed) return;
      add(listed[1], listed[2], `:${at + 1}`);
      // A child that is not `METHOD /path` is kept whole, so the check names it rather than skipping it.
      for (const part of listed[3] ? listed[3].split(LISTED_SPLIT) : []) {
        const child = LISTED_CHILD.exec(part);
        add(child ? child[1] : 'GET', child ? child[2] : `/${part}`, `:${at + 1} (batch subrequest)`);
      }
    });
  } else if (/\.(trace|schedule)\.txt$/.test(name)) {
    for (const m of text.matchAll(SCHEDULE_LINE)) add(m[1], m[2], '');
  } else {
    // A batch body held as an escaped JSON string is matched here too: its subrequest lines are a method then an absolute URL.
    for (const m of text.matchAll(URL_AFTER_METHOD)) add(m[1], underRoot(m[2]), '', versionOf(m[2]));
  }
  return out;
}

function recordedRoutes(roots) {
  const out = [];
  for (const root of roots) {
    const files = fs.statSync(root).isDirectory() ? walk(root) : [root];
    for (const file of files.sort()) {
      if (!/\.(jsonl|json|txt)$/.test(file)) continue;
      out.push(...routesOfText(fs.readFileSync(file, 'utf8'), path.relative(path.dirname(roots[0]), file).split(path.sep).join('/')));
    }
  }
  return out;
}

// A path split at each `/` outside a key or a parameter list, each part with its name, the text inside its `(...)` (null without one)
// and whether that text is a key: an empty `()` (`roles()`, `WhoAmI()`) addresses no row, so it is not one.
//   EntityDefinitions(LogicalName='a/b')/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata
//   -> [{ name: 'EntityDefinitions', key: "LogicalName='a/b'", keyed: true }, { name: 'Attributes', key: null, keyed: false }, ...]
function segmentsOf(pathPart) {
  const parts = [];
  let current = '';
  let depth = 0;
  let quoted = false;
  for (const ch of pathPart) {
    if (ch === "'" && depth > 0) quoted = !quoted;
    else if (!quoted && ch === '(') depth += 1;
    else if (!quoted && ch === ')') depth -= 1;
    if (ch === '/' && depth === 0 && !quoted) { parts.push(current); current = ''; } else current += ch;
  }
  parts.push(current);
  return parts.filter((p) => p !== '').map((p) => {
    const open = p.indexOf('(');
    const key = open === -1 ? null : p.slice(open + 1, p.lastIndexOf(')') > open ? p.lastIndexOf(')') : p.length);
    return { name: open === -1 ? p : p.slice(0, open), key, keyed: key !== null && key !== '' };
  });
}

// One send as a record: its verb, its API version (null when the form records none), its path segments with their keys, and its
// query as [option, decoded value] pairs in the order sent, so a route is compared as a tuple rather than as text:
//   GET /api/data/v9.2/EntityDefinitions?$select=LogicalName%2CPrivileges
//   -> { verb: 'GET', version: 'v9.2', segments: [{ name: 'EntityDefinitions', key: null }], query: [['$select', 'LogicalName,Privileges']] }
function recordOf({ method, route, version = null }) {
  const q = route.indexOf('?');
  const pathPart = q === -1 ? route : route.slice(0, q);
  const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
  const query = q === -1 || q === route.length - 1 ? [] : route.slice(q + 1).split('&').map((pair) => {
    const eq = pair.indexOf('=');
    return eq === -1 ? [decode(pair), ''] : [decode(pair.slice(0, eq)), decode(pair.slice(eq + 1))];
  });
  return { verb: method, version, segments: segmentsOf(pathPart.replace(/^\//, '')).map(({ name, key }) => ({ name, key })), query };
}

// The all-tables privilege map as a record: a GET of unkeyed EntityDefinitions, nothing after it, and one query option, $select with
// exactly the fixture's columns (sent with ',' or '%2C'). Null when `record` is that read, the difference otherwise.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api
function privilegeMapRecordProblem(record, names) {
  const expected = { verb: 'GET', segments: [{ name: 'EntityDefinitions', key: null }], query: [['$select', names.privilegeMap.select.join(',')]] };
  const actual = { verb: record.verb, segments: record.segments, query: record.query };
  return JSON.stringify(actual) === JSON.stringify(expected) ? null : `the privilege map read must be ${JSON.stringify(expected)}, not ${JSON.stringify(actual)}`;
}

const BOUND = 'Microsoft.Dynamics.CRM.';
const lc = (value) => String(value).toLowerCase();
const listed = (map, key, value) => own(map, key) && Array.isArray(map[key]) && map[key].includes(value);

// Report explicit fixture exceptions separately. Return null when a collector records the exception, or a problem without one.
function acceptedException(label, accepted) {
  if (!accepted) return `${label} is an accepted exception, not proven`;
  accepted.add(label);
  return null;
}

// Whether `op` may follow `state` under the documented binding in the fixture. The wildcard checks collection binding, not whether
// every table implements the operation.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-actions#bound-actions
function boundOperationProblem(op, state, names, accepted) {
  const ops = names.operations;
  const bound = own(ops.bound, op) ? ops.bound[op] : own(ops.environmentGated, op) ? ops.environmentGated[op] : null;
  if (!bound) return `'${op}' is not a bound operation the fixture knows`;
  const binding = bound.binding === 'entity' ? 'one row' : 'the collection';
  if (state.kind !== 'set') return `bound operation '${op}' is bound to ${binding} of a table, not to '${state.of}'`;
  if (state.keyed !== (bound.binding === 'entity')) return `bound operation '${op}' is bound to ${binding} of '${state.of}', not to ${state.keyed ? 'one row' : 'the collection'}`;
  if (bound.sets === '*' || bound.sets.includes(state.of)) return null;
  if (listed(names.acceptedExceptions.bindings, op, state.of)) return acceptedException(`binding ${op} on ${state.of}`, accepted);
  return `bound operation '${op}' is not bound to '${state.of}'`;
}

// The first problem with one route (`/roles(<id>)/appmoduleroles_association/$ref?...`), or null when it passes this check.
// `created` holds custom sets certified by a matching recorded successful create and replay. `accepted` collects explicit
// exceptions the route needed (see acceptedException).
function routeProblem(route, names, { created = new Set(), accepted } = {}) {
  const q = route.indexOf('?');
  const pathPart = q === -1 ? route : route.slice(0, q);
  const query = q === -1 ? '' : route.slice(q + 1);
  const segs = segmentsOf(pathPart.replace(/^\//, ''));
  if (!segs.length) return 'no resource';
  const [first, ...rest] = segs;
  let state;
  if (first.name === '$batch') return rest.length ? 'a path after $batch' : null;
  if (own(names.metadataSets, first.name)) state = { kind: 'metadata', of: first.name, keyed: first.keyed && first.key.trim() !== '' };
  else if (own(names.entitySets, first.name) || created.has(first.name)) state = { kind: 'set', of: first.name, keyed: first.keyed };
  else if (own(names.acceptedExceptions.entitySets, first.name)) {
    const problem = acceptedException(`entity set ${first.name}`, accepted);
    if (problem) return problem;
    state = { kind: 'set', of: first.name, keyed: first.keyed };
  } else if (names.operations.unbound.includes(first.name)) state = { kind: 'end' };
  else return `'${first.name}' is not an entity set, metadata set or unbound operation the fixture knows`;
  for (const seg of rest) {
    const step = (() => {
      if (state.kind === 'end') return null;
      if (seg.name.startsWith(BOUND)) {
        const op = seg.name.slice(BOUND.length);
        if (state.kind === 'metanav') return listed(names.casts, state.of, op) ? { kind: 'end' } : null;
        // One metadata row cast to its derived type, e.g. RelationshipDefinitions(SchemaName='x')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata
        // to select the one-to-many columns. The row has a key that is not blank; a type name is no call and holds no key, so
        // `...Metadata()` and `...Metadata(SchemaName='y')` are refused. Keys and casts as documented:
        // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/retrieve-metadata-name-metadataid
        // https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api
        if (state.kind === 'metadata') return state.keyed && seg.key === null && listed(names.casts, state.of, op) ? { kind: 'end' } : null;
        const problem = boundOperationProblem(op, state, names, accepted);
        return problem ? { problem } : { kind: 'end' };
      }
      if (seg.name === '$ref') return state.kind === 'nav' ? { kind: 'end' } : null;
      if (seg.name === '$value') return state.kind === 'column' ? { kind: 'end' } : null;
      if (state.kind === 'metadata') return listed(names.metadataNavigations, state.of, seg.name) ? { kind: 'metanav', of: seg.name } : null;
      if (state.kind === 'set') {
        if (listed(names.navigations, state.of, seg.name)) return { kind: 'nav', of: seg.name };
        if (listed(names.columnValues, state.of, seg.name)) return { kind: 'column', of: seg.name };
        if (listed(names.acceptedExceptions.columnValues, state.of, seg.name)) {
          const problem = acceptedException(`column value ${state.of}/${seg.name}`, accepted);
          return problem ? { problem } : { kind: 'column', of: seg.name };
        }
      }
      return null;
    })();
    if (!step) return `'${seg.name}' after '${state.of || 'an operation'}' is not a navigation, cast, column value or bound operation the fixture knows`;
    if (step.problem) return step.problem;
    state = step;
  }
  return queryProblem(first, rest, query, names);
}

// Check query option names. The stock privilege-map request also has a pinned projection; a filter or page limit could omit a table.
function queryProblem(first, rest, query, names) {
  if (!query) return null;
  const pairs = query.split('&').map((pair) => {
    const eq = pair.indexOf('=');
    return [eq === -1 ? pair : pair.slice(0, eq), eq === -1 ? '' : pair.slice(eq + 1)];
  });
  for (const [key] of pairs) {
    if (!names.queryOptions.includes(key) && !/^@[A-Za-z]\w*$/.test(key)) return `query option '${key}' is not one the fixture knows`;
  }
  const select = pairs.find(([key]) => key === '$select');
  const selected = select ? decodeURIComponent(select[1]).split(',') : [];
  if (first.name === 'EntityDefinitions' && !first.keyed && !rest.length && selected.includes('Privileges')) {
    return selected.includes('MetadataId') ? tableDefinitionsProblem(`/${first.name}?${query}`) : privilegeMapProblem(`/${first.name}?${query}`, names);
  }
  return null;
}

// The build's read of every table's privileges, held to the one documented shape: all tables, `LogicalName` and `Privileges` and
// nothing else, no filter, no page size. Any other shape is not the map: a narrowed or paged read cannot show that a privilege applies
// to no other table, and a selection without `Privileges` carries none.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/entitymetadata
function privilegeMapProblem(route, names) {
  const exact = `/EntityDefinitions?$select=${names.privilegeMap.select.join(',')}`;
  let decoded;
  try { decoded = decodeURIComponent(route); } catch { decoded = route; }
  return decoded === exact ? null : `the all-tables privilege read must be exactly ?$select=${names.privilegeMap.select.join(',')}`;
}

// The build's read of several tables' own definitions, the source the map is compared with, held to its one shape: the fields a definition
// read by name selects, and a filter that names each table whole. Anything wider or narrower than named tables is not this read.
//   /EntityDefinitions?$select=LogicalName,MetadataId,Privileges&$filter=LogicalName eq 'contoso_a' or LogicalName eq 'contoso_b'
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api
const TABLE_DEFINITIONS = /^\/EntityDefinitions\?\$select=LogicalName,MetadataId,Privileges&\$filter=LogicalName eq '\w+'(?: or LogicalName eq '\w+')+$/;
function tableDefinitionsProblem(route) {
  let decoded;
  try { decoded = decodeURIComponent(route); } catch { decoded = route; }
  return TABLE_DEFINITIONS.test(decoded) ? null : 'the read of several tables\' definitions must be exactly ?$select=LogicalName,MetadataId,Privileges&$filter=LogicalName eq \'<table>\' or ...';
}

// Check a fake's logical-name and entity-set pair against the fixture. Custom sets require recorded create and replay evidence.
// Report explicit fixture exceptions through `acceptedException`.
function tableProblem(logical, set, names, { custom = false, created = new Set(), accepted } = {}) {
  if (custom) return created.has(set) ? null : `custom table '${logical}' -> '${set}' is not one a recorded run creates`;
  const byTable = (map) => Object.entries(map).find(([, v]) => lc(v.table) === lc(logical));
  const proven = byTable(names.entitySets);
  const excepted = proven ? null : byTable(names.acceptedExceptions.entitySets);
  const known = proven || excepted;
  if (!known) return `table '${logical}' (set '${set}') is not in the fixture`;
  if (known[0] !== set) return `table '${logical}' is served as '${known[0]}', not '${set}'`;
  return excepted ? acceptedException(`entity set ${set}`, accepted) : null;
}

// Null when a name a fake declares (helpers/fake-routes.js) is one the fixture lets it declare, the problem otherwise. `served`: an
// entity set, metadata set or unbound operation the fixture knows, `$batch`, or an accepted exception (collected into `accepted`, see
// acceptedException); never a name the fixture records as unserved. `unserved`: only a name the fixture records as one a live
// environment answers 404 (declaredUnserved), which the fake must answer the same way.
function declarationProblem(name, names, { kind = 'served', accepted } = {}) {
  if (kind === 'unserved') return own(names.declaredUnserved, name) ? null : `'${name}' is declared unserved, but the fixture does not record it as a name a live environment answers 404`;
  if (own(names.declaredUnserved, name)) return `'${name}' is a name a live environment answers 404; a fake may declare it only as unserved`;
  if (name === '$batch' || own(names.entitySets, name) || own(names.metadataSets, name) || names.operations.unbound.includes(name)) return null;
  if (own(names.acceptedExceptions.entitySets, name)) return acceptedException(`entity set ${name}`, accepted);
  return `'${name}' is not an entity set, metadata set or unbound operation the fixture knows`;
}

// A custom set is certified only by a matching recorded successful create and replay. A missing or ambiguous answer certifies nothing.
// Match the `POST <root>/EntityDefinitions` answer by op, call and attempt, require an integer 2xx status and OData-EntityId,
// then let `replay(text)` recover the set name from the sent definition.
//   {"ev":"send","op":"POST https://.../api/data/v9.0/EntityDefinitions","call":1,"attempt":1,...,"body":{"text":"{\"SchemaName\":\"contoso_project\",...}"}}
//   {"ev":"answer","op":"POST https://.../api/data/v9.0/EntityDefinitions","call":1,"attempt":1,"status":204,"headers":[["odata-entityid","string","https://.../EntityDefinitions(<id>)"]],...}
// `createdSetsOf` reads the streams given as [{ name, text }] (a test can fail or drop one create); `createdSets` reads every stream
// under `root`.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-update-entity-definitions-using-web-api#create-a-table
function streamsUnder(root) {
  return walk(root).filter((f) => f.endsWith('.jsonl')).sort()
    .map((file) => ({ name: path.relative(root, file).split(path.sep).join('/'), text: fs.readFileSync(file, 'utf8') }));
}
async function createdSets(root, replay) {
  return createdSetsOf(streamsUnder(root), replay);
}
async function createdSetsOf(streams, replay) {
  const created = new Map();
  for (const { name, text } of streams) {
    const sends = [];
    const answers = new Map();
    text.split('\n').forEach((line, at) => {
      if (!line.startsWith('{"ev":"send"') && !line.startsWith('{"ev":"answer"')) return;
      const ev = JSON.parse(line);
      const id = `${ev.op}|${ev.call}|${ev.attempt}`;
      if (ev.ev === 'answer') answers.set(id, ev);
      else if (ev.method === 'POST' && underRoot(ev.url) === '/EntityDefinitions' && ev.body && typeof ev.body.text === 'string') sends.push({ id, text: ev.body.text, at: at + 1 });
    });
    for (const send of sends) {
      const answer = answers.get(send.id);
      const named = answer && (answer.headers || []).some(([header, , value]) => lc(header) === 'odata-entityid' && value);
      const succeeded = answer && Number.isInteger(answer.status) && answer.status >= 200 && answer.status <= 299;
      if (!succeeded || !named) continue;
      const set = await replay(send.text);
      if (!set) continue;
      if (!created.has(set)) created.set(set, []);
      created.get(set).push(`${name}:${send.at}`);
    }
  }
  return created;
}

module.exports = {
  recordedRoutes, routesOfText, routeProblem, tableProblem, privilegeMapProblem, privilegeMapRecordProblem, recordOf, declarationProblem, createdSets,
  createdSetsOf, streamsUnder, segmentsOf, underRoot, versionOf,
};
