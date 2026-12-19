'use strict';

const { createAzHttpClient } = require('../host/sdk-http-client.js');
const { odataLit } = require('./odata.js');
const { rawErrorText, reasonWindow } = require('./pcf-error-text.js');

const CUSTOM_CONTROL_SELECT = ['customcontrolid', 'name', 'version', 'componentstate', 'ismanaged'];
const FORM_SELECT = ['formid', 'name', 'type'];
const SOLUTION_SELECT = ['solutionid', '_publisherid_value', 'ismanaged'];
const PUBLISHER_SELECT = ['publisherid', 'customizationprefix'];
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Where-used is the registered solution dependency graph only. It is not proof of Liquid or text
// references, so an empty result is never a "safe to delete" verdict for a PCF control.
const WHERE_USED_CAVEAT = "registered solution dependencies only — not proof of Liquid or text references; an empty result is not 'safe to delete'";

// PCF only reads: a handful of row queries and two governed reads (a form's FormXML and a control's registered dependents). It
// edits no artifact, so it uses the SDK's native families on one connection — Records for the queries, Discovery for the reads —
// and no authoring session: no workspace is opened or written. `workspaceDir` is unused and kept only so that a caller passing
// the HTTP client third (the tests) keeps working; `--workspace <dir>` on pcf-inventory.js and verify-pcf.js is still accepted, and its value ignored.
// One connection per call of this factory: the SDK keeps no lookup between family calls (a query reads the table's
// EntitySetName each time), and a connection needs no disposal: only an authoring session is disposed of, and PCF opens none.
async function makePcfSdk(env, workspaceDir, httpClient = createAzHttpClient(env)) {
  const { createDataverseConnection, createRecordsApi, createDiscoveryApi } = require('./sdk-core.js');
  // `deadlockResend: false`: the HTTP client (host/sdk-http-client.js) already re-sends a read answered 5xx, a deadlock victim
  // included, so the SDK sends each read once and the two layers never multiply.
  const connection = createDataverseConnection({ instanceUrl: env, httpClient, deadlockResend: false });
  const records = createRecordsApi(connection);
  const discovery = createDiscoveryApi(connection);
  return {
    queryRecords: (table, options) => records.queryRecords(table, options),
    readResource: (request) => discovery.readResource(request),
  };
}

async function findCustomControl(sdk, name) {
  const rows = await sdk.queryRecords('customcontrol', {
    select: CUSTOM_CONTROL_SELECT,
    filter: `name eq '${odataLit(name)}'`,
    top: 2,
  });
  if (!rows || rows.length === 0) return null;
  if (rows.length > 1) throw new Error(`More than one custom control named '${name}' was found`);
  return customControlRow(rows[0]);
}

async function listCustomControls(sdk, opts = {}) {
  const options = {
    select: CUSTOM_CONTROL_SELECT,
    paginate: true,
  };
  if (!opts.includeManaged) options.filter = 'ismanaged eq false';
  const rows = await sdk.queryRecords('customcontrol', options);
  return (rows || []).map(customControlRow);
}

function customControlRow(row) {
  // SDK queryRecords('customcontrol') returns projected Dataverse rows shaped like:
  // { customcontrolid, name, version, componentstate, ismanaged }.
  return {
    id: row && row.customcontrolid,
    name: row && row.name,
    version: row && row.version,
    componentState: row && row.componentstate,
    isManaged: row && row.ismanaged,
  };
}

async function findForm(sdk, { table, form, types = [2, 7] }) {
  const typeList = (types || []).map((t) => Number(t)).filter((t) => Number.isFinite(t));
  const clauses = [
    `objecttypecode eq '${odataLit(table)}'`,
    formTypePredicate(typeList),
    isGuid(form) ? `formid eq ${form}` : `name eq '${odataLit(form)}'`,
  ].filter(Boolean);
  const rows = await sdk.queryRecords('systemform', {
    select: FORM_SELECT,
    filter: clauses.join(' and '),
    paginate: true,
  });
  if (!rows || rows.length === 0) throw new Error(`No form matched '${form}' on table '${table}'`);
  if (rows.length > 1) {
    const candidates = rows.map((r) => `${r.name || '(unnamed)'} (${r.formid || 'no id'}, type ${r.type == null ? 'unknown' : r.type})`).join('; ');
    throw new Error(`Several forms matched '${form}' on table '${table}': ${candidates}`);
  }
  // SDK queryRecords('systemform') returns projected Dataverse rows shaped like:
  // { formid, name, type }.
  const row = rows[0];
  return { formid: row.formid, name: row.name, type: row.type };
}

function formTypePredicate(typeList) {
  if (!typeList.length) return null;
  // Live Dataverse rejected the plain OData operator here:
  //   HTTP 501 ... $filter=... type in (2,7) ... The query node In is not supported
  // Dataverse documents filtering but supports `Microsoft.Dynamics.CRM.In` as a function rather
  // than the OData `in` operator in this endpoint, so keep the simple equality chain the Web API
  // accepts for systemform type filters.
  // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/filter-rows
  return `(${typeList.map((type) => `type eq ${type}`).join(' or ')})`;
}

async function readFormXml(sdk, formId, opts = {}) {
  const layer = opts.layer || 'published';
  if (layer !== 'draft' && layer !== 'published') throw new Error(`Unsupported FormXML layer '${layer}'`);
  // A plain systemform GET returns the published layer; the draft needs the RetrieveUnpublished bound function, which the
  // SDK's governed read takes only on its `unpublished` plane. Both are catalogued routes of Discovery readResource.
  const path = layer === 'draft'
    ? `/systemforms(${formId})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`
    : `/systemforms(${formId})?$select=formxml`;
  let res;
  try {
    res = await sdk.readResource({ path, response: 'json', plane: layer === 'draft' ? 'unpublished' : 'published' });
  } catch (err) {
    // An answer that is not a success names its status and nothing the service wrote: the earlier raw read printed
    // "FormXML for <id> (draft) could not be read (HTTP 404)" and withheld the body, which can quote the form or the request.
    // Any other failure (the SDK's transport failure, say) is thrown as it is, as the earlier raw read let it through.
    const status = httpStatusOf(err);
    if (status) throw new Error(`FormXML for ${formId} (${layer}) could not be read (HTTP ${status})`, { cause: err });
    throw err;
  }
  // readResource answers both form reads as:
  // { kind: 'json', status: 200, body: { formxml: '<form>...</form>' }, paging: { complete: true, pagesRead: 1 } }.
  const xml = res && res.body && res.body.formxml;
  if (typeof xml !== 'string') throw new Error(`FormXML for ${formId} (${layer}) was missing from the response`);
  return xml;
}

async function dependentsOf(sdk, customControlId) {
  const path = `/RetrieveDependentComponents(ObjectId=@o,ComponentType=@t)?@o=${customControlId}&@t=66`;
  try {
    // RetrieveDependentComponents is a catalogued read function of Discovery readResource, aliases included.
    const res = await sdk.readResource({ path, response: 'json' });
    // RetrieveDependentComponents returns `dependency` entities, for example:
    // { value: [{ dependentcomponenttype: 60, dependentcomponentobjectid: '<systemformid>',
    //             requiredcomponenttype: 66, requiredcomponentobjectid: '<customcontrolid>' }] }.
    // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/dependency
    // Older tests used ComponentType/ObjectId, so those aliases remain as a compatibility fallback
    // for any SDK/proxy that projects the response with legacy casing.
    return {
      ok: true,
      rows: (((res && res.body && res.body.value) || []).map((r) => ({
        type: firstDefined(r.dependentcomponenttype, r.ComponentType, r.componentType),
        objectId: firstDefined(r.dependentcomponentobjectid, r.ObjectId, r.objectId),
      }))).filter((r) => r.type != null || r.objectId),
    };
  } catch (err) {
    return { ok: false, reason: errorReason(err) };
  }

  function firstDefined(...values) {
    return values.find((value) => value !== undefined && value !== null);
  }
}

async function formsContainingControl(sdk, name) {
  try {
    const rows = await sdk.queryRecords('systemform', {
      select: ['formid', 'name'],
      filter: `contains(formxml,'${odataLit(name)}')`,
      paginate: true,
    });
    // The fallback query returns projected rows shaped like:
    // { formid: '<guid>', name: 'Main form name' }.
    return {
      ok: true,
      rows: (rows || []).map((r) => ({ formid: r.formid, name: r.name })),
    };
  } catch (err) {
    return { ok: false, reason: errorReason(err) };
  }
}

async function solutionPrefix(sdk, uniqueName) {
  const solutions = await sdk.queryRecords('solution', {
    select: SOLUTION_SELECT,
    filter: `uniquename eq '${odataLit(uniqueName)}'`,
    top: 2,
  });
  if (!solutions || solutions.length === 0) throw new Error(`Solution '${uniqueName}' was not found`);
  if (solutions.length > 1) throw new Error(`More than one solution matched '${uniqueName}'`);
  const solution = solutions[0];
  // SDK queryRecords('solution') returns projected rows shaped like:
  // { solutionid, _publisherid_value, ismanaged }.
  if (solution.ismanaged) throw new Error(`Solution '${uniqueName}' is a managed solution; choose an unmanaged solution`);
  const publisherId = solution._publisherid_value;
  if (!publisherId) throw new Error(`Solution '${uniqueName}' does not include a publisher lookup`);

  const publishers = await sdk.queryRecords('publisher', {
    select: PUBLISHER_SELECT,
    filter: `publisherid eq ${publisherId}`,
    top: 1,
  });
  const publisher = publishers && publishers[0];
  // SDK queryRecords('publisher') returns projected rows shaped like:
  // { publisherid, customizationprefix }.
  if (!publisher || !publisher.customizationprefix) throw new Error(`The publisher for solution '${uniqueName}' could not be resolved`);
  return publisher.customizationprefix;
}

function isGuid(value) {
  return GUID_RE.test(String(value || ''));
}

const HTTP_FAILURE = /^HTTP (\d{3}) from \S+: ([\s\S]*)$/;
// The earlier pcf cut a where-used reason to its first 200 characters; the cut is kept, so a reason reads as it did.
const REASON_CUT = 200;

// The where-used reason, as the earlier pcf printed it.
//
// A failed SDK read throws a ConnectionError whose message names the status, the URL and the SDK's own pick of the server's message,
// and whose non-enumerable `cause` is the answer's body as the service sent it (parsed JSON, or the text of a text answer):
//   message  "HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveDependentComponents(...)?@o=<id>&@t=66: Access is denied."
//   cause    { error: { code: '0x80040220', message: 'Access is denied.' } }
// The earlier pcf read the raw answer itself and printed `HTTP <status>: <message>` with the message taken from the body's
// `error.message`, `Error.message` or `message` — in that order, and nothing else — or `HTTP <status>` alone. So the body is read
// here the same way, and the SDK's pick is not used: it also prints the body of a text answer (an HTML or plain-text error page from a
// gateway, which the earlier pcf withheld) and reads `Message`, and it does not read `Error.message`. The URL is left out, as before.
// Any other error (the SDK's failure to reach Dataverse at all, say) is the text errorText prints for it (pcf-error-text.js), the
// reason included — "Run 'az login' first.", a network error.
//
// Either text is cut to its first 200 characters as before, with every token this process obtained that the cut text reaches taken
// out first (reasonWindow): cutting first could leave the first characters of a token, which no guard can tell from ordinary text.
function errorReason(err) {
  let message;
  try {
    message = err && err.message ? String(err.message) : '';
  } catch {
    message = '';
  }
  if (!message) return 'read failed';
  const http = HTTP_FAILURE.exec(message);
  if (http) {
    const said = serviceMessage(err);
    const shown = said ? reasonWindow(said, REASON_CUT) : null;
    return shown ? `HTTP ${http[1]}: ${shown}` : `HTTP ${http[1]}`;
  }
  return reasonWindow(rawErrorText(err), REASON_CUT) || reasonWindow(message, REASON_CUT) || 'read failed';
}

// The message of an HTTP failure's body, chosen as the earlier pcf chose it (above); '' when there is none. The body is the error's
// `cause`, read from its descriptor so that no getter is run, and a body whose fields cannot be read counts as none.
function serviceMessage(err) {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(err, 'cause');
    const body = descriptor && descriptor.value;
    if (!body || typeof body !== 'object') return '';
    const said = (body.error && body.error.message) || (body.Error && body.Error.message) || body.message;
    return said ? String(said) : '';
  } catch {
    return '';
  }
}
function httpStatusOf(err) {
  try {
    const http = HTTP_FAILURE.exec(err && err.message ? String(err.message) : '');
    return http ? http[1] : null;
  } catch {
    return null;
  }
}

module.exports = {
  WHERE_USED_CAVEAT,
  makePcfSdk,
  findCustomControl,
  listCustomControls,
  findForm,
  readFormXml,
  dependentsOf,
  formsContainingControl,
  solutionPrefix,
};
