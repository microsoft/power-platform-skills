'use strict';
// solution.addPage - add an app, its generative pages and their connection references to an unmanaged solution, so a connector-bound
// page travels to another environment with what it needs. The command line is scripts/add-page-to-solution.js.
//
// Why each component is added (live-verified): the appmodule (type 80, AddRequiredComponents=true) pulls its sitemap and
// appmodulecomponent rows but NOT the page, so each page's uxagentproject row is added itself (which pulls its uxagentprojectfile
// rows, config.json with the connector bindings among them); a connection reference is a component of its own, added so the bindings
// resolve in the target environment. The app is optional: a page is a component of its own and an app is not one of its required
// components, so a run that names only pages adds only pages.
//
// Order, and why nothing is written until everything is known:
//   1. Every id must be a GUID and something must be named - refused (INVALID_INPUT) at admission (admit, below), before any port,
//      hook or token source is read; every connection reference name must be text that can be sent (well-formed, no control
//      character, not blank, a lookup URL that fits the transport's limit with the bound origin) - refused (INVALID_INPUT) before any request.
//   2. The two custom tables' component types (their ObjectTypeCode is allocated per environment) and each connection reference's id
//      are read - a failed read stops the run, and an answer that is not exactly one row of the name asked for with a GUID id stops
//      it as having changed nothing (outcome `nothing`), the solution untouched.
//   3. Then the writes, app first: a run that stops part-way never leaves pages in the solution without the app whose navigation
//      opens them. One that stops after a part was added names the parts that were (`details.added`, in the shape of the answer), since the
//      solution keeps them.
// A repeated id (in any letter case) is added once: adding the same component twice is a wasted write.
//
// The environment port: `origin()` answers the bound origin, `request({ method, path, body })` answers `{ status, data }` for a path under the Web API root, and
// `ensureOk(answer, context)` throws the host's explanation of an answer that is not a success (on the command line, the Azure CLI
// identity a 401 was refused for - a host concern, so the host words it). A host that supplies neither is refused
// CAPABILITY_UNAVAILABLE, naming the port, before any request.
const { R } = require('../contract/result-schema.js');
const { FORM_GUID_RE } = require('../contract/app-spec-data.js');
const { canonicalODataString, odataFilterLiteral, sameODataString } = require('../contract/odata.js');
const { dataverseOrigin } = require('../contract/dataverse-origin.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { UXAGENTPROJECT_LOGICAL_NAME, PAGE_ADD_REQUIRED_COMPONENTS } = require('../contract/operation-inputs.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { componentTypePath, componentTypeOf } = lazyFunctions(() => require('../features/pages/solution.js'));

// AppModule is a stable system component type; the two custom-table component types are read per environment.
const APPMODULE_COMPONENT_TYPE = 80;
const CONNECTION_REFERENCE_LOGICAL_NAME = 'connectionreference';

// The first spelling of each id, keeping order; the letter case of a GUID or a logical name does not make it another component.
function unique(list, canonical = (v) => v) {
  const seen = new Set();
  return list.filter((v) => {
    const key = canonical(v).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function readComponentType(environment, logicalName) {
  const res = await environment.request({ method: 'GET', path: componentTypePath(logicalName), body: null });
  environment.ensureOk(res, `Resolve component type for ${logicalName}`);
  return componentTypeOf(res.data, logicalName);
}

// An answer to a lookup that cannot be added - more than one row, a row of another name or of none, a row with no id or one that is
// not a GUID: refused before the first write, so nothing was added (see `run`).
const CONNECTION_REFERENCE_ANSWER_REFUSED = 'CONNECTION_REFERENCE_ANSWER_REFUSED';

// The lookup of one connection reference, by its logical name. The name is the caller's text; it goes into the $filter value as one
// encoded OData literal (odataFilterLiteral), so for `new_a&b` the path is
//   connectionreferences?$filter=connectionreferencelogicalname eq 'new_a%26b'&$select=connectionreferenceid,connectionreferencelogicalname&$top=1
// and for a name of letters, digits and `_` it is the path this lookup always sent, but for the logical name it now also selects:
// the answer is checked against the name asked for.
const lookupPath = (logicalName) => `connectionreferences?$filter=connectionreferencelogicalname eq ${odataFilterLiteral(logicalName)}`
  + '&$select=connectionreferenceid,connectionreferencelogicalname&$top=1';

// The longest lookup URL sent: the hosted transport refuses a URL longer than MAX_URL_LENGTH (32768, engine/ports/http.js), and a name
// whose lookup would not fit is refused before any request, not sent to be refused by the transport after the reads before it. What is
// measured is the URL as it goes on the socket: the bound origin (canonical, as dataverseRequest joins it), the Web API root and the path,
// serialised as the WHATWG URL parser serialises it (Node's request client and fetch both send `new URL(text).href`). The path is ASCII
// by construction - the literal is percent-encoded (odataFilterLiteral), the rest is this file's text - and the parser writes four of its
// characters in a query as three each (the special-query percent-encode set: space, `"`, `<`, `>` and `'`; `#` cannot occur, it is
// encoded), so for `connectionreferences?$filter=connectionreferencelogicalname eq 'o''b'&...` the two spaces and four quotes each count
// three: a quote in a name is six characters on the wire.
// See https://url.spec.whatwg.org/#special-query-percent-encode-set
const MAX_URL_LENGTH = 32768;
const WEB_API_ROOT = '/api/data/v9.2/';
function lookupUrlLength(origin, logicalName) {
  const path = lookupPath(logicalName);
  const base = dataverseOrigin(String(origin)) || String(origin).trim().replace(/\/+$/, '');
  return base.length + WEB_API_ROOT.length + path.length + 2 * (path.match(/[ "'<>]/g) || []).length;
}
// The ASCII controls (U+0000-U+001F), DEL and the U+0080-U+009F controls (whose NEL is a line break to some readers). No logical name holds one.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

// Why a connection reference name cannot be looked up, or null. Checked for every name before the first request of the run, on the RAW
// text: a control character at either end is refused here, never trimmed away by the canonical form the name is then sent in.
function referenceNameProblem(logicalName, origin) {
  if (!logicalName.isWellFormed()) return 'is not well-formed text (it holds an unpaired surrogate)';
  if (CONTROL.test(logicalName)) return 'holds a control character';
  if (canonicalODataString(logicalName) === '') return 'is blank';
  if (lookupUrlLength(origin, logicalName) > MAX_URL_LENGTH) return `is too long: its lookup URL would be longer than ${MAX_URL_LENGTH} characters`;
  return null;
}

// The command line's comma-joined `--connection-refs` list (scripts/add-page-to-solution.js): empty entries dropped, and an entry trimmed
// only when it holds no control character. String.trim also takes a tab or a line break, so trimming first would turn `contoso_ref<TAB>`
// into a name that is then looked up and added; kept raw, it is refused (referenceNameProblem) before any request.
function connectionReferenceList(text) {
  return (text || '').split(',').map((s) => (CONTROL.test(s) ? s : s.trim())).filter(Boolean);
}

// Each name as a message shows it: escaped and bounded (engine/support/shown-text.js). Required at the first message, not at load.
const { shownText, shownValue } = lazyFunctions(() => require('../support/shown-text.js'));
// A value the service answered, as a refusal quotes it: a string read for credential shapes and URL queries WHOLE (diagnosticText) before
// it is escaped and cut to SHOWN_MAX, as a JWT cut before its second dot is no longer one; anything else is described by its type only.
const answeredValue = (value) => shownValue(typeof value === 'string' ? diagnosticText(value) : value);
const refused = (message) => Object.assign(new Error(`${message} Nothing was added.`), { code: CONNECTION_REFERENCE_ANSWER_REFUSED });

// The environment port also answers `origin()`, the bound origin each lookup URL is measured against (referenceNameProblem).
async function readConnectionReferences(environment, refs) {
  // Every name is checked before the first lookup, so a name that cannot be sent leaves nothing read and nothing written.
  const origin = environment.origin();
  for (const logicalName of refs) {
    const problem = referenceNameProblem(logicalName, origin);
    if (problem) throw new Error(`Connection reference name '${shownText(logicalName)}' ${problem}. Nothing was added.`);
  }
  const resolved = [];
  for (const logicalName of refs) {
    const shown = shownText(logicalName);
    const lookup = await environment.request({ method: 'GET', path: lookupPath(logicalName), body: null });
    environment.ensureOk(lookup, `Lookup connection reference ${shown}`);
    // The answer is { "value": [ { "connectionreferenceid": "<guid>", "connectionreferencelogicalname": "<name>", ... } ] }. No row is
    // "not found", as it always was. The row's id becomes the ComponentId of a write, so the answer must be exactly one row of the
    // name asked for, with a GUID id: anything else is refused before anything is written - never read as "not found".
    const rows = lookup.data?.value;
    if (!Array.isArray(rows) || !rows.length) throw new Error(`Connection reference '${shown}' not found in env`);
    if (rows.length > 1) throw refused(`The lookup of connection reference '${shown}' answered ${rows.length} rows, where one was asked for.`);
    const [row] = rows;
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw refused(`The lookup of connection reference '${shown}' answered a row that is not a record (${answeredValue(row)}).`);
    }
    const answered = row.connectionreferencelogicalname;
    if (!sameODataString(answered, logicalName)) {
      const named = answered === undefined || answered === null ? 'no name'
        : typeof answered === 'string' ? `the name ${answeredValue(answered)}` : `a name that is ${answeredValue(answered)}`;
      throw refused(`The lookup of connection reference '${shown}' answered a row with ${named}.`);
    }
    const id = row.connectionreferenceid;
    if (id === undefined || id === null || id === '') throw refused(`The lookup of connection reference '${shown}' answered a row with no id.`);
    // Held to the same GUID rule as the ids the caller named. A damaged or unexpected reply can carry a number, an object or a braced
    // or padded string, so the type is checked too.
    if (typeof id !== 'string' || !FORM_GUID_RE.test(id)) {
      throw refused(`Connection reference '${shown}' has a connectionreferenceid that is not a GUID (${answeredValue(id)}).`);
    }
    resolved.push({ logicalName, id });
  }
  return resolved;
}

async function addComponent(environment, solutionUniqueName, componentId, componentType, addRequired) {
  const body = { ComponentId: componentId, ComponentType: componentType, SolutionUniqueName: solutionUniqueName, AddRequiredComponents: addRequired };
  const res = await environment.request({ method: 'POST', path: 'AddSolutionComponent', body });
  environment.ensureOk(res, `Add component ${componentId} (type ${componentType}) to ${solutionUniqueName}`);
}

// A part as a message names it, e.g. `page 2222...`, `connection reference contoso_ref (4444...)`.
const PART = { appmodule: 'app', uxagentproject: 'page', connectionreference: 'connection reference' };
const partText = ({ type, id, logicalName }) => (logicalName === undefined ? `${PART[type]} ${id}` : `${PART[type]} ${shownText(logicalName)} (${id})`);
// What the command line prints for a failed run: once a part was added, an answer with the parts, in the shape a success gives them (its
// `error` is printed on stderr too); else the error the run threw, or a refusal in the operation's words, as it always was.
function failureShown(error) {
  const added = error.details && error.details.added;
  if (Array.isArray(added)) return { ok: false, error: error.message, added };
  return 'cause' in error ? error.cause : new Error(error.message);
}

module.exports = {
  id: 'solution.addPage',
  summary: 'Add an app, its generative pages and their connection references to an unmanaged solution.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['origin', 'request', 'ensureOk'] },
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['solutionUniqueName', 'pageIds', 'connectionRefs'],
    properties: {
      solutionUniqueName: { type: 'string', description: 'the unmanaged solution to add to' },
      appId: { type: 'string', description: 'the app module to add first (with its required components); none adds only the pages and references' },
      pageIds: { type: 'array', description: 'the generative pages (uxagentproject ids) to add' },
      connectionRefs: { type: 'array', description: 'the connection references (logical names) the pages are bound through' },
    },
  },
  admit(input) {
    // Each refusal names the input field it is about as a finding: what the safe envelope keeps of an INVALID_INPUT, whose text it drops.
    const refuse = (message, fields, code = 'invalid') => ({ message, findings: fields.map((field) => ({ code, path: [field] })), details: { field: fields[0] } });
    // The input shape says each is a list; what it holds is checked here, as nothing past this point could read a non-text id.
    const notText = ['pageIds', 'connectionRefs'].filter((field) => !input[field].every((v) => typeof v === 'string'));
    if (notText.length) return refuse(`${notText.join(' and ')} must list text only. Nothing was added to ${input.solutionUniqueName}.`, notText, 'wrong-type');
    const { solutionUniqueName, appId } = input;
    const pageIds = unique(input.pageIds);
    // A padded or decomposed spelling of a name is the reference it spells (canonicalODataString), so it is one reference, not two. A
    // name holding a control character is kept as it is, so it is refused below rather than folded into a name that can be sent.
    const refs = unique(input.connectionRefs, (v) => (CONTROL.test(v) ? v : canonicalODataString(v)));
    const badApp = appId !== undefined && !FORM_GUID_RE.test(appId);
    const badPages = pageIds.filter((id) => !FORM_GUID_RE.test(id));
    if (badApp || badPages.length) {
      const malformed = [...(badApp ? [`app id '${appId}'`] : []), ...badPages.map((id) => `page id '${id}'`)];
      return refuse(`Not a GUID: ${malformed.join(', ')}. Nothing was added to ${solutionUniqueName}.`, [...(badApp ? ['appId'] : []), ...(badPages.length ? ['pageIds'] : [])]);
    }
    // A list of separators only (`--page-ids ,`) names nothing: with no app, that is a run with nothing to do - said, not reported as done.
    if (appId === undefined && !pageIds.length && !refs.length) {
      return refuse(`Nothing to add: name an app, --page-ids or --connection-refs. Nothing was added to ${solutionUniqueName}.`, ['appId', 'pageIds', 'connectionRefs'], 'required');
    }
    return [];
  },
  async run({ input, ports, failure, CODES, tokens }) {
    const { solutionUniqueName, appId } = input;
    const pageIds = unique(input.pageIds);
    const refs = unique(input.connectionRefs, (v) => (CONTROL.test(v) ? v : canonicalODataString(v)));
    // A name that cannot be sent as it was given (see referenceNameProblem) is refused here, before the reads of the component types: it
    // needs the bound origin, which only the port knows, so it is not a check of admission.
    const origin = ports.environment.origin();
    const badRef = refs.map((name) => [name, referenceNameProblem(name, origin)]).find(([, problem]) => problem);
    if (badRef) {
      return failure(CODES.INVALID_INPUT, `Connection reference name '${shownText(badRef[0])}' ${badRef[1]}. Nothing was added to ${solutionUniqueName}.`, {
        details: { field: 'connectionRefs' }, safe: { findings: [{ code: 'invalid', path: ['connectionRefs'] }] },
      });
    }
    // The reads and writes below go through these two, so each crossing of the environment port is one direct call here.
    // The run's tokens go along only when the host gave the engine a token source: the port then signs with them, and the engine takes
    // every one out of what the run hands back. A command line's port reads its own.
    const sendWith = tokens ? { tokens } : {};
    const environment = {
      origin: () => origin,
      request: (call) => ports.environment.request(call, sendWith),
      ensureOk: (res, context) => ports.environment.ensureOk(res, context),
    };
    const pageComponentType = pageIds.length ? await readComponentType(environment, UXAGENTPROJECT_LOGICAL_NAME) : null;
    const referenceComponentType = refs.length ? await readComponentType(environment, CONNECTION_REFERENCE_LOGICAL_NAME) : null;
    let references = [];
    try {
      if (refs.length) references = await readConnectionReferences(environment, refs);
    } catch (err) {
      // Every lookup is read before the first write, so an answer that cannot be added leaves the solution untouched: said as such.
      // Any other failed read is thrown on as before.
      if (err.code !== CONNECTION_REFERENCE_ANSWER_REFUSED) throw err;
      return failure(CODES.OPERATION_FAILED, err.message, { outcome: 'nothing', cause: err });
    }

    const added = [];
    try {
      if (appId !== undefined) {
        await addComponent(environment, solutionUniqueName, appId, APPMODULE_COMPONENT_TYPE, true);
        added.push({ type: 'appmodule', id: appId });
      }
      for (const pageId of pageIds) {
        await addComponent(environment, solutionUniqueName, pageId, pageComponentType, PAGE_ADD_REQUIRED_COMPONENTS);
        added.push({ type: 'uxagentproject', id: pageId });
      }
      for (const { logicalName, id } of references) {
        await addComponent(environment, solutionUniqueName, id, referenceComponentType, false);
        added.push({ type: 'connectionreference', logicalName, id });
      }
    } catch (err) {
      // With nothing added before it, the failure is all there is to say, and is thrown on as it always was. Its own message names the part
      // that failed. The outcome stays 'unknown': that part's answer may be a lost one. An add of a part already there changes nothing
      // (docs/architecture.md, the one POST that keeps the older retry loop), so the whole run may be sent again.
      if (!added.length) throw err;
      return failure(CODES.OPERATION_FAILED, `${(err && err.message) || String(err)}\nAlready added to ${solutionUniqueName}: ${added.map(partText).join(', ')}. The solution keeps them. Once the error is resolved, run the same command again to add the rest: adding a part that is already there changes nothing.`,
        { outcome: 'unknown', details: { added }, cause: err });
    }
    return { added };
  },
  // The kinds are this operation's; the ids are the caller's, and a reference's id is read from the environment.
  result: R.object({
    added: R.list(R.object({
      type: R.engine(['appmodule', 'uxagentproject', 'connectionreference']),
      id: R.presence,
      logicalName: R.authored,
    })),
  }),
  APPMODULE_COMPONENT_TYPE,
  CONNECTION_REFERENCE_LOGICAL_NAME,
  // The two reads, over an environment port, and the split of the reference list, for the command line (scripts/add-page-to-solution.js).
  readComponentType,
  readConnectionReferences,
  connectionReferenceList,
  failureShown,
};
