'use strict';
// The client roles a write operation's root (write-root.js) mints connections for, each with the credential audience it is
// signed for, the methods it may send, the ones it sends exactly once and — for every role but the main one — the RESOURCES
// it may send them to. A role is a fixed row here, not a caller's option: what a connection may do is decided by the table the
// root reads, so a producer cannot widen its own client. An auxiliary role is a capability over its own resources, not a
// method filter: a command-state client that could PATCH any row would be a second, uncounted Dataverse writer.
//
//   dataverse            the operation's main Dataverse client: every method the Web API takes, on any resource under the Web
//                        API root (its path as the URL parses, so a dot segment cannot climb out of it), a change set and a
//                        request of bytes included; the send-once rules are the gate run's own (configuration scopes, workflow
//                        effects), nothing added here.
//   command-state        the reads engine/features/commands/command-state-transport.js makes (READ_PATHS) and its one write: a conditional
//                        PATCH of ONE app action row, `/appactions(<lower-case id>)`, carrying If-Match with the row's entity
//                        tag (`W/"<digits>"`, so the platform answers 412 rather than create a row) and a body of `hidden`
//                        and/or `isdisabled`, true or false, and nothing else. Sent once whatever answers it: a second send
//                        of a PATCH that may have committed is refused 412 against the version the first one made, which reads
//                        exactly like another maker's edit.
//   translation-export   the bound ExportTranslation action and nothing else: a POST of `{ SolutionName }` to
//                        `/solutions/Microsoft.Dynamics.CRM.ExportTranslation` (engine/verify/translation-labels.js), sent once
//                        (a retried export re-runs the job).
//   compat               the SDK's connection and connector reads on the Power Apps service: its OWN credential (never the
//                        Dataverse token), GET only, on the hosts the SDK's classic route can name — the two Business
//                        Application Platform hosts and `api.powerapps.com` or a name under it (scripts/lib/
//                        power-apps-service-client.js lists why each is there) — https, no port, no credentials in the URL,
//                        and only the three reads that client's header lists: an environment on a BAP host, the connections
//                        and one connector (`apis/<name>`) on a runtime host.
// Every Dataverse role's URL is on the run's pinned origin (the session refuses any other) under a Web API root this engine
// speaks (v9.0, v9.2). The engine may not read scripts/lib, so the rows are written out here; the role tests hold them to those
// modules' rules.

const ROLES = Object.freeze({
  dataverse: Object.freeze({ audience: 'dataverse', methods: Object.freeze(['GET', 'POST', 'PATCH', 'PUT', 'DELETE']), once: Object.freeze([]) }),
  'command-state': Object.freeze({ audience: 'dataverse', methods: Object.freeze(['GET', 'PATCH']), once: Object.freeze(['PATCH']) }),
  'translation-export': Object.freeze({ audience: 'dataverse', methods: Object.freeze(['POST']), once: Object.freeze(['POST']) }),
  compat: Object.freeze({ audience: 'powerapps', methods: Object.freeze(['GET']), once: Object.freeze([]) }),
});

const BAP_HOSTS = Object.freeze(['api.bap.microsoft.com', 'test.api.bap.microsoft.com']);
const RUNTIME_HOST = 'api.powerapps.com';
const RUNTIME_LABELS = /^[a-z0-9][a-z0-9.-]*$/;
const BAP_READ = /^\/providers\/Microsoft\.BusinessAppPlatform\/environments\/[A-Za-z0-9-]+$/;
const RUNTIME_READS = Object.freeze([/^\/providers\/Microsoft\.PowerApps\/connections$/, /^\/providers\/Microsoft\.PowerApps\/apis\/[A-Za-z0-9_.-]+$/]);

// The Web API root, e.g. `/api/data/v9.2`, then a '/': what follows it is the resource the role rules judge.
const API_ROOT = /^\/api\/data\/v9\.[02](?=\/)/;
const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// command-state-transport.js READ_PATHS, written out (the role test holds them equal).
const COMMAND_READS = Object.freeze([
  /^\/appmodules\?/,
  /^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?/,
  /^\/appmodulecomponents\?/,
  /^\/EntityDefinitions\(LogicalName='[a-z_][a-z0-9_]*'\)\?\$select=[A-Za-z,]+$/,
  /^\/EntityDefinitions\([0-9a-f-]{36}\)\?\$select=[A-Za-z,]+$/,
  /^\/appactions\?/,
  /^\/appactions\([0-9a-f-]{36}\)\?\$select=[a-z_,]+$/,
]);
const COMMAND_ROW = new RegExp(`^/appactions\\(${GUID}\\)$`);
// command-state-contract.js ROW_VERSION: a weak entity tag of digits, as the platform frames a row's version.
const ROW_VERSION = /^W\/"\d+"$/;
const ROW_FLAGS = Object.freeze(['hidden', 'isdisabled']);
const EXPORT_ACTION = '/solutions/Microsoft.Dynamics.CRM.ExportTranslation';

// The JSON object a request's body is, or null. The admission sees the body as the client will send it — the JSON text it
// serialised (send-hooks.js `decide`), e.g. `{"hidden":true}` — so it is judged as that text parses, the same object the
// service will read; a body that is no JSON text of an object is none of a role's requests.
function objectOf(body) {
  if (typeof body !== 'string') return null;
  let value;
  try { value = JSON.parse(body); } catch { return null; }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
// The caller's header names, in any casing, of OWN data properties only: an accessor would run code at every read.
function headerNames(headers) {
  if (headers === undefined || headers === null) return [];
  if (typeof headers !== 'object') return null;
  const names = Reflect.ownKeys(headers);
  if (names.some((name) => typeof name !== 'string' || !('value' in Object.getOwnPropertyDescriptor(headers, name)))) return null;
  return names;
}

// Each auxiliary role's resource rule, over the request's method, the resource after the API root (path and query as the caller
// wrote them: the patterns are command-state-transport.js's, which judge the text it sends) and the request: whether it is
// one the role sends. Nothing but the listed shapes is admitted, so a new use of a role is a change to this table.
const RESOURCES = Object.freeze({
  'command-state': (method, resource, request) => {
    const names = headerNames(request.headers);
    if (names === null) return false;
    if (method === 'GET') return names.length === 0 && request.body == null && COMMAND_READS.some((re) => re.test(resource));
    if (!COMMAND_ROW.test(resource) || names.length !== 1 || names[0].toLowerCase() !== 'if-match') return false;
    const tag = request.headers[names[0]];
    const body = objectOf(request.body);
    if (typeof tag !== 'string' || !ROW_VERSION.test(tag) || body === null) return false;
    const keys = Object.keys(body);
    return keys.length > 0 && keys.every((k) => ROW_FLAGS.includes(k) && typeof body[k] === 'boolean');
  },
  'translation-export': (method, resource, request) => {
    const names = headerNames(request.headers);
    const body = objectOf(request.body);
    if (names === null || names.length !== 0 || resource !== EXPORT_ACTION || body === null) return false;
    const keys = Object.keys(body);
    return keys.length === 1 && keys[0] === 'SolutionName' && typeof body.SolutionName === 'string' && body.SolutionName !== '';
  },
});

/** The resource of a Dataverse URL after its Web API root, or null for one that is not an absolute URL under such a root. */
function resourceOf(url, parse) {
  const facts = typeof url === 'string' ? parse(url) : null;
  if (!facts || typeof facts.origin !== 'string' || !url.startsWith(`${facts.origin}/`)) return null;
  const path = url.slice(facts.origin.length);
  const root = API_ROOT.exec(path);
  return root ? path.slice(root[0].length) : null;
}

/** The row of `role`, or null for a role the table does not have (own keys only: `toString` is no role). */
function roleOf(role) {
  return typeof role === 'string' && Object.prototype.hasOwnProperty.call(ROLES, role) ? ROLES[role] : null;
}

/**
 * The role's rule, as a read policy is written (send-hooks.js `composeAdmission`: `(scope, request)`, throwing to refuse):
 * composed before the gate's admission, so a request the role does not send spends no ticket. Its method first
 * (`refuse.method`), then its target (`refuse.target`): for the main role a path under the Web API root, for an auxiliary
 * role its resource; `parse` is the host's URL facts.
 * The refusal names neither the URL nor the body: they can carry a row's tag, and naming them helps no maker.
 */
function rolePolicy(role, refuse, parse) {
  const row = roleOf(role);
  const resources = Object.hasOwn(RESOURCES, role) ? RESOURCES[role] : null;
  return (scope, request) => {
    const method = request && typeof request.method === 'string' ? request.method.toUpperCase() : '';
    if (!row.methods.includes(method)) throw refuse.method(`The ${role} client does not send ${method || 'that method'}; nothing was sent.`);
    // The main role judges the path alone: the session has already refused any other origin, and any resource under the root is its.
    if (role === 'dataverse') {
      const facts = typeof request.url === 'string' ? parse(request.url) : null;
      if (facts && typeof facts.pathname === 'string' && API_ROOT.test(facts.pathname)) return;
      throw refuse.target(`The ${role} client sends only under the environment's Web API root (v9.0 or v9.2); that ${method} is outside it, and nothing was sent.`);
    }
    // Every other row without a resource rule (compat: its reads are judged by the compat connection itself) keeps no target rule here.
    if (resources === null) return;
    const resource = request.binary === true ? null : resourceOf(request.url, parse);
    if (resource === null || !resources(method, resource, request)) throw refuse.target(`The ${role} client sends only its own requests; that ${method} is not one of them, and nothing was sent.`);
  };
}

/** The role's send-once rule (the gate's `decisions({ sendOnce })`): every request of a method the row sends once. */
function sendOnceOf(role) {
  const row = roleOf(role);
  return (method) => row.once.includes(String(method).toUpperCase());
}

/** Whether URL facts (engine/support/url-facts.js) name a host the compat credential may be sent to (the Power Apps service client's rule). */
function compatTarget(facts) {
  if (!facts || facts.protocol !== 'https:' || facts.port !== '' || facts.username !== '' || facts.password !== '') return false;
  const host = facts.hostname;
  if (BAP_HOSTS.includes(host) || host === RUNTIME_HOST) return true;
  return host.endsWith(`.${RUNTIME_HOST}`) && RUNTIME_LABELS.test(host.slice(0, -RUNTIME_HOST.length - 1));
}

/** Whether URL facts name one of the compat role's reads: on a host its credential may go to, one of the SDK's three reads. */
function compatRead(facts) {
  if (!compatTarget(facts)) return false;
  return BAP_HOSTS.includes(facts.hostname) ? BAP_READ.test(facts.pathname) : RUNTIME_READS.some((re) => re.test(facts.pathname));
}

module.exports = { ROLES, roleOf, rolePolicy, sendOnceOf, compatTarget, compatRead, COMMAND_READS, ROW_VERSION, EXPORT_ACTION };
