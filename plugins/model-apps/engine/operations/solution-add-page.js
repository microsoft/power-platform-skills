'use strict';
// solution.addPage — add an app, its generative pages and their connection references to an unmanaged solution, so a connector-bound
// page travels to another environment with what it needs. The command line is scripts/add-page-to-solution.js.
//
// Why each component is added (live-verified): the appmodule (type 80, AddRequiredComponents=true) pulls its sitemap and
// appmodulecomponent rows but NOT the page, so each page's uxagentproject row is added itself (which pulls its uxagentprojectfile
// rows, config.json with the connector bindings among them); a connection reference is a component of its own, added so the bindings
// resolve in the target environment. The app is optional: a page is a component of its own and an app is not one of its required
// components, so a run that names only pages adds only pages.
//
// Order, and why nothing is written until everything is known:
//   1. Every id must be a GUID and something must be named — refused (INVALID_INPUT) before any request.
//   2. The two custom tables' component types (their ObjectTypeCode is allocated per environment) and each connection reference's id
//      are read — a failed read, or an id that is not a GUID, stops the run with the solution untouched.
//   3. Then the writes, app first: a run that stops part-way never leaves pages in the solution without the app whose navigation
//      opens them.
// A repeated id (in any letter case) is added once: adding the same component twice is a wasted write.
//
// The environment port: `request({ method, path, body })` answers `{ status, data }` for a path under the Web API root, and
// `ensureOk(answer, context)` throws the host's explanation of an answer that is not a success (on the command line, the Azure CLI
// identity a 401 was refused for — a host concern, so the host words it). A host that supplies neither is refused
// CAPABILITY_UNAVAILABLE, naming the port, before any request.
const { R } = require('../contract/result-schema.js');
const { FORM_GUID_RE } = require('../contract/app-spec-data.js');
const { odataLit } = require('../contract/odata.js');
const { diagnosticText, shapeReplacer } = require('../contract/token-shapes.js');
const { UXAGENTPROJECT_LOGICAL_NAME, PAGE_ADD_REQUIRED_COMPONENTS } = require('../contract/operation-inputs.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { componentTypePath, componentTypeOf } = lazyFunctions(() => require('../features/pages/solution.js'));

// AppModule is a stable system component type; the two custom-table component types are read per environment.
const APPMODULE_COMPONENT_TYPE = 80;
const CONNECTION_REFERENCE_LOGICAL_NAME = 'connectionreference';

// The first spelling of each id, keeping order; the letter case of a GUID or a logical name does not make it another component.
function unique(list) {
  const seen = new Set();
  return list.filter((v) => {
    const key = v.toLowerCase();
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

async function readConnectionReferences(environment, refs) {
  const resolved = [];
  for (const logicalName of refs) {
    const path = `connectionreferences?$filter=connectionreferencelogicalname eq '${odataLit(logicalName)}'`
      + '&$select=connectionreferenceid&$top=1';
    const lookup = await environment.request({ method: 'GET', path, body: null });
    environment.ensureOk(lookup, `Lookup connection reference ${logicalName}`);
    const id = lookup.data?.value?.[0]?.connectionreferenceid;
    if (!id) throw new Error(`Connection reference '${logicalName}' not found in env`);
    // The id becomes the ComponentId of a write, so it is held to the same GUID rule as the ids the caller named, and before anything
    // is written. A damaged or unexpected reply can carry a number, an object or a braced or padded string, so the type is checked too.
    if (typeof id !== 'string' || !FORM_GUID_RE.test(id)) {
      // The id is a service's answer: read for shapes whole before it is cut, as a JWT cut before its second dot is no longer one.
      throw new Error(`Connection reference '${logicalName}' has a connectionreferenceid that is not a GUID (${diagnosticText(String(JSON.stringify(id, shapeReplacer))).slice(0, 80)}).`);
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

module.exports = {
  id: 'solution.addPage',
  summary: 'Add an app, its generative pages and their connection references to an unmanaged solution.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['request', 'ensureOk'] },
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
  async run({ input, ports, failure, CODES, tokens }) {
    // Each refusal names the input field it is about as a finding: what the safe envelope keeps of an INVALID_INPUT, whose text it drops.
    const refuse = (message, fields, code = 'invalid') => failure(CODES.INVALID_INPUT, message, {
      details: { field: fields[0] }, safe: { findings: fields.map((field) => ({ code, path: [field] })) },
    });
    // The input shape says each is a list; what it holds is checked here, as nothing past this point could read a non-text id.
    const notText = ['pageIds', 'connectionRefs'].filter((field) => !input[field].every((v) => typeof v === 'string'));
    if (notText.length) return refuse(`${notText.join(' and ')} must list text only. Nothing was added to ${input.solutionUniqueName}.`, notText, 'wrong-type');
    const { solutionUniqueName, appId } = input;
    const pageIds = unique(input.pageIds);
    const refs = unique(input.connectionRefs);
    const badApp = appId !== undefined && !FORM_GUID_RE.test(appId);
    const badPages = pageIds.filter((id) => !FORM_GUID_RE.test(id));
    if (badApp || badPages.length) {
      const malformed = [...(badApp ? [`app id '${appId}'`] : []), ...badPages.map((id) => `page id '${id}'`)];
      return refuse(`Not a GUID: ${malformed.join(', ')}. Nothing was added to ${solutionUniqueName}.`, [...(badApp ? ['appId'] : []), ...(badPages.length ? ['pageIds'] : [])]);
    }
    // A list of separators only (`--page-ids ,`) names nothing: with no app, that is a run with nothing to do — said, not reported as done.
    if (appId === undefined && !pageIds.length && !refs.length) {
      return refuse(`Nothing to add: name an app, --page-ids or --connection-refs. Nothing was added to ${solutionUniqueName}.`, ['appId', 'pageIds', 'connectionRefs'], 'required');
    }
    // The reads and writes below go through these two, so each crossing of the environment port is one direct call here.
    // The run's tokens go along only when the host gave the engine a token source: the port then signs with them, and the engine takes
    // every one out of what the run hands back. A command line's port reads its own.
    const sendWith = tokens ? { tokens } : {};
    const environment = { request: (call) => ports.environment.request(call, sendWith), ensureOk: (res, context) => ports.environment.ensureOk(res, context) };
    const pageComponentType = pageIds.length ? await readComponentType(environment, UXAGENTPROJECT_LOGICAL_NAME) : null;
    const referenceComponentType = refs.length ? await readComponentType(environment, CONNECTION_REFERENCE_LOGICAL_NAME) : null;
    const references = refs.length ? await readConnectionReferences(environment, refs) : [];

    const added = [];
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
  // The two reads, over an environment port, for the command line's own exports (scripts/add-page-to-solution.js).
  readComponentType,
  readConnectionReferences,
};
