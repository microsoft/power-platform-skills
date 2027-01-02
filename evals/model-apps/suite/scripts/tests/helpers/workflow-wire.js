'use strict';
// An in-memory Dataverse workflow table, as a TRANSPORT: the `request(opts)` the plugin's real HTTP client
// (host/sdk-http-client.js createAzHttpClient) sends through. The declared business-rule and process-flow tests drive the
// REAL vendored SDK and the real client (with the workflow-effect gate) over it, so the SDK's own WFOM serializer and
// parser, the client's retry and send-once rules, and the gate are all exercised, and every request is counted.
//
// What it serves, as the platform does:
//   POST workflows(00000000-…)/Microsoft.Dynamics.CRM.CreateProcessWithWfomJson  {"Entity":{"workflowid":…},"WfomJson":"…"}
//        a business rule, created Draft under the id the body carries (an id that exists answers 412)
//   POST workflows(00000000-…)/Microsoft.Dynamics.CRM.UpdateProcessWithWfomJson  the same body, rewrites the WfomJson
//   GET  workflows(<id>)/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson       {"Entity":{…},"WfomJson":"…"} + ETag
//   POST workflows {"workflowid":…,"xaml":…}                                      a process flow, created Draft
//   PATCH workflows(<id>) {…}                                                      merges the body (a state change, a XAML edit)
//   GET  workflows(<id>)?$select=…                                                 the row + ETag;  DELETE workflows(<id>)
//   GET  organizations…, EntityDefinitions(LogicalName='…')…                      the language and the entity-set name
// Every write moves the row's version (`W/"<n>"`). With `enforceIfMatch` (the default) a write whose `If-Match` is not
// the row's version answers 412 and changes nothing — what a service that enforces the version token does. With
// `enforceIfMatch: false` the header is ignored: the negative control, a double that cannot prove a conditional write.
//
// `advance(match)` moves the row the next matching request names one version on before that request is served.
// `script(match, answer)` makes the next request that `match`es answer `answer` instead: `{ statusCode, body }`, or
// `{ error, code }` for a transport failure after the send (a lost answer). The request is still recorded, and is
// applied unless `answer.unapplied` — so a 503 or a lost answer can be one the service did carry out.
//
// `renumberSteps` (the default) stores a rule's WFOM as the platform keeps it: the platform renames every step on save,
// so the `name` of each step under a `steps.list` is `Step_<its 1-based position among its siblings>`, whatever the
// sender called it. Recorded (one condition, one action), sent -> read back:
//   WorkflowStep "Step_0" > ConditionStep "Step_1" > ConditionBranchStep "Step_2" > SetVisibilityStep "Step_3"   (sent)
//   WorkflowStep "Step_0" > ConditionStep "Step_1" > ConditionBranchStep "Step_1" > SetVisibilityStep "Step_1"   (read back)
// `renumberSteps: false` keeps the sent names: the double the earlier tests ran on, which could not see the renaming.
// `rewrite(wfom)` is one more thing the platform does to the content it stores, for a test that needs it.
const ORIGIN = 'https://contoso.crm.dynamics.com';
// The columns the rules of these tests give a value for. A rule is switched on only with their types known.
const COLUMNS = { new_status: 'Picklist', new_owner: 'String', new_notes: 'Memo', new_subject: 'String', contoso_status: 'Picklist', contoso_notes: 'Memo' };
const ZERO = '00000000-0000-0000-0000-000000000000';
const ENTITY_SETS = { workflow: 'workflows', processstage: 'processstages' };
const GUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

function createWorkflowWire({ enforceIfMatch = true, renumberSteps = true, rewrite = (wfom) => wfom } = {}) {
  const rows = new Map();
  const log = [];
  const scripted = [];
  const advances = [];
  const deleted = [];
  const json = (statusCode, body, headers = {}) => ({ statusCode, headers, body: body === undefined ? '' : JSON.stringify(body) });
  const notFound = () => json(404, { error: { code: '0x80040217', message: 'workflow With Id Does Not Exist' } });
  const stale = () => json(412, { error: { code: '0x80060882', message: 'The version of the existing record doesn\'t match the RowVersion property provided.' } });
  const etagOf = (r) => `W/"${r.version}"`;
  const bump = (r) => { r.version += 1; };
  // A rule's trigger scope as Create/UpdateProcessWithWfomJson carry it on Entity: 2 = the table (scope Entity),
  // 1 = all forms (AllForms, no form id). Kept on the row and read back, so a scope edit is observable.
  const scopeOf = (e) => ({
    processtriggerscope: e.processtriggerscope == null ? 2 : e.processtriggerscope,
    processtriggerformid: e.processtriggerformid == null ? null : e.processtriggerformid,
  });
  const stored = (wfom) => rewrite(renumberSteps ? renumberedSteps(wfom) : wfom);
  const conditionalFails = (r, headers) => {
    const held = headerValue(headers, 'if-match');
    return enforceIfMatch && held && held !== '*' && held !== etagOf(r);
  };

  function apply(method, p, body, headers, query = '') {
    let m = /^workflows\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.RetrieveProcessWithWfomJson/i.exec(p);
    if (m && method === 'GET') {
      const r = rows.get(m[1].toLowerCase());
      if (!r || r.kind !== 'rule') return notFound();
      return json(200, { Entity: { workflowid: r.workflowid, name: r.name, description: r.description == null ? '' : r.description, primaryentity: r.primaryentity, statecode: r.statecode, processtriggerscope: r.processtriggerscope, processtriggerformid: r.processtriggerformid }, WfomJson: r.wfom }, { etag: etagOf(r) });
    }
    m = /^workflows\(([^)]+)\)\/Microsoft\.Dynamics\.CRM\.(Create|Update)ProcessWithWfomJson$/i.exec(p);
    if (m && method === 'POST') {
      const id = String(body.Entity.workflowid).toLowerCase();
      if (m[2] === 'Create') {
        if (rows.has(id)) return json(412, { error: { code: '0x80040237', message: 'Cannot insert duplicate key.' } });
        rows.set(id, { kind: 'rule', workflowid: id, category: 2, type: 1, name: body.Entity.name, description: body.Entity.description, primaryentity: body.Entity.primaryentity, ...scopeOf(body.Entity), wfom: stored(body.WfomJson), statecode: 0, statuscode: 1, version: 1 });
        return json(200, { workflowid: id }, { etag: 'W/"1"' });
      }
      const r = rows.get(id);
      if (!r) return notFound();
      if (conditionalFails(r, headers)) return stale();
      r.wfom = stored(body.WfomJson);
      if (body.Entity.description !== undefined) r.description = body.Entity.description;
      if (body.Entity.name !== undefined) r.name = body.Entity.name;
      Object.assign(r, scopeOf(body.Entity));
      bump(r);
      return json(200, { workflowid: id }, { etag: etagOf(r) });
    }
    if (/^workflows$/i.test(p) && method === 'POST') {
      const id = String(body.workflowid).toLowerCase();
      if (rows.has(id)) return json(412, { error: { code: '0x80040237', message: 'Cannot insert duplicate key.' } });
      const r = { ...body, kind: 'bpf', workflowid: id, statecode: 0, statuscode: 1, version: 1 };
      rows.set(id, r);
      return json(201, { workflowid: id, '@odata.etag': etagOf(r) }, { etag: etagOf(r), 'odata-entityid': `${ORIGIN}/api/data/v9.2/workflows(${id})` });
    }
    m = /^workflows\(([^)]+)\)$/i.exec(p);
    if (m) {
      const id = m[1].replace(/'/g, '').toLowerCase();
      const r = rows.get(id);
      if (method === 'GET') {
        if (!r) return notFound();
        const { kind, version, wfom, ...fields } = r;
        return json(200, { '@odata.etag': etagOf(r), ...fields }, { etag: etagOf(r) });
      }
      if (method === 'PATCH') {
        if (!r) return notFound();
        if (conditionalFails(r, headers)) return stale();
        Object.assign(r, body);
        bump(r);
        return json(204, undefined, { etag: etagOf(r) });
      }
      if (method === 'DELETE') {
        if (!r) return notFound();
        if (conditionalFails(r, headers)) return stale();
        rows.delete(id);
        deleted.push(id);
        return json(204);
      }
    }
    if (/^organizations/i.test(p)) return json(200, { value: [{ organizationid: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', languagecode: 1033 }] });
    // The types of a table's columns, as the environment has them (`wire.columns`, logical name -> AttributeType; a test may give others): only the
    // ones the filter names. The SDK's own read asks for the display names too, and is answered as before.
    if (/\/Attributes$/.test(p) && wire.columns && !/DisplayName/.test(query)) {
      const asked = [...decodeURIComponent(query).matchAll(/LogicalName eq '([^']+)'/g)].map((m) => m[1]);
      return json(200, { value: asked.filter((n) => wire.columns[n]).map((n) => ({ LogicalName: n, AttributeType: wire.columns[n] })) });
    }
    // Which kind of date the table's date columns hold (`wire.dateKinds`, logical name -> DateTimeBehavior; UserLocal where a test says none).
    if (/\/Microsoft\.Dynamics\.CRM\.DateTimeAttributeMetadata$/.test(p)) {
      return json(200, { value: Object.keys(wire.columns || {}).filter((n) => wire.columns[n] === 'DateTime').map((n) => ({ LogicalName: n, DateTimeBehavior: { Value: (wire.dateKinds || {})[n] || 'UserLocal' }, CanChangeDateTimeBehavior: { Value: true } })) });
    }
    if (/^EntityDefinitions/i.test(p)) {
      const name = (/LogicalName='([^']+)'/.exec(p) || [])[1] || '';
      return json(200, { MetadataId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', LogicalName: name, EntitySetName: ENTITY_SETS[name] || `${name}s`, ObjectTypeCode: 4703 });
    }
    if (/^workflows$/i.test(p) && method === 'GET') {
      const keep = rowFilter(new URLSearchParams(query).get('$filter'));
      return json(200, { value: [...rows.values()].filter(keep).map(({ kind, version, wfom, ...fields }) => ({ '@odata.etag': `W/"${version}"`, ...fields })) });
    }
    return method === 'GET' ? json(200, { value: [] }) : json(204);
  }

  async function request(req) {
    const url = new URL(req.url);
    const p = decodeURIComponent(url.pathname.replace(/^\/api\/data\/v[\d.]+\//, ''));
    const raw = req.body == null ? null : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
    const entry = { method: String(req.method).toUpperCase(), url: req.url, path: p, query: url.search, body, headers: { ...(req.headers || {}) } };
    log.push(entry);
    const ahead = advances.findIndex((match) => match(entry));
    if (ahead >= 0) {
      advances.splice(ahead, 1);
      const m = /^workflows\(([^)]+)\)/i.exec(p);
      const r = m && rows.get(m[1].replace(/'/g, '').toLowerCase());
      if (r) bump(r);
    }
    const at = scripted.findIndex((s) => s.match(entry));
    if (at >= 0) {
      const [{ answer }] = scripted.splice(at, 1);
      if (!answer.unapplied) apply(entry.method, p, body, entry.headers, url.search);
      if (answer.error) return { error: answer.error, code: answer.code || 'ECONNRESET' };
      return json(answer.statusCode, answer.body);
    }
    return apply(entry.method, p, body, entry.headers, url.search);
  }

  // A compact line per request, for pinning a complete request list: `GET workflows(<id>)/…Retrieve…`, with every
  // GUID but the zero one written as <id> so a pin does not depend on which id a test derived.
  const lineOf = (e) => `${e.method} ${e.path.replace(GUID, (g) => (g === ZERO ? g : '<id>'))}${e.query && /\$select=/.test(e.query) ? '?$select' : ''}`;

  const wire = {
    columns: { ...COLUMNS },
    request,
    log,
    rows,
    deleted,
    script(match, answer) { scripted.push({ match, answer }); },
    // The next request that `match`es finds the row it names one version on, as after a maker's save between the run's read
    // and its write: a conditional write carrying the version the run read then answers 412 and changes nothing.
    advance(match) { advances.push(match); },
    writes() { return log.filter((e) => e.method !== 'GET'); },
    lines(from = 0) { return log.slice(from).map(lineOf); },
    row(id) { return rows.get(String(id).toLowerCase()) || null; },
  };
  return wire;
}

// The `$filter` the workflow reads send: `eq` comparisons joined by `and`, each value quoted ('' escapes a quote) or bare
// (a number or a GUID), e.g.
//   category eq 2 and type eq 1 and name eq 'Hide fax' and primaryentity eq 'account'
//   workflowid eq 12345678-1234-4234-8234-123456789abc
// A filter of any other shape matches every row, so a read this double cannot evaluate sees the whole table.
function rowFilter(filter) {
  if (!filter) return () => true;
  const terms = [];
  for (const part of String(filter).split(/\s+and\s+/i)) {
    const m = /^\s*(\w+)\s+eq\s+(?:'((?:[^']|'')*)'|(\S+))\s*$/i.exec(part);
    if (!m) return () => true;
    terms.push([m[1].toLowerCase(), (m[2] !== undefined ? m[2].replace(/''/g, "'") : m[3]).toLowerCase()]);
  }
  return (row) => terms.every(([field, value]) => String(row[field] == null ? '' : row[field]).toLowerCase() === value);
}

// The WFOM document with its steps renamed as the platform renames them on save (see `renumberSteps`). A body this
// double cannot parse is stored as sent, so a test that sends a malformed document still sees its own bytes.
function renumberedSteps(wfom) {
  let doc;
  try { doc = JSON.parse(wfom); } catch { return wfom; }
  const walk = (step) => {
    const list = step && step.steps && step.steps.list;
    if (!Array.isArray(list)) return;
    list.forEach((child, i) => {
      if (child && typeof child === 'object') { child.name = `Step_${i + 1}`; walk(child); }
    });
  };
  walk(doc);
  return JSON.stringify(doc);
}

// Every step name of a WFOM document, depth first in document order, e.g. ['Step_1', 'Step_1', 'Step_1'] for a stored
// one-condition, one-action rule: what a test compares to show the stored names are not the ones sent.
function stepNames(wfom) {
  const out = [];
  const walk = (step) => {
    const list = step && step.steps && step.steps.list;
    if (Array.isArray(list)) for (const child of list) if (child && typeof child === 'object') { out.push(child.name); walk(child); }
  };
  walk(JSON.parse(wfom));
  return out;
}

function headerValue(headers, name) {
  for (const [k, v] of Object.entries(headers || {})) if (k.toLowerCase() === name) return v;
  return undefined;
}

module.exports = { createWorkflowWire, stepNames, ORIGIN, ZERO };
