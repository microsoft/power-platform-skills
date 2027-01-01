'use strict';
// What the environment says about who can OPEN a model-driven app: the security roles associated with it - the N:N `appmoduleroles` relationship, the
// rows the app launcher reads to decide which apps a user without a maker-level role sees. READ-ONLY: nothing here writes, and every failure is an
// answer ({ ok: false, reason } / { state: 'unreadable' }), never a throw, because both callers report what they could not read instead of failing on it.
//
//   verify-model-app.js  appIdFor / appRoleIdsFor - the ids of the roles a deployed app has, to prove the app is associated with the roles its personas author.
//                        They read as they always did: the published layer, and an answer that carries no list is read as no ids (verify then FAILS the persona's
//                        check, the safe side).
//   persona-restore.js   appRoleIdsComplete - the same ids for the managed download's persona proof, read strictly (see its comment): there a missing id
//                        is written into the spec as `appAccess: false`, so a short or malformed answer must be a refusal, not a shorter list.
//   write-app-spec-doc.js  appRolesOf - the roles (by name) an app has, for the design document: an extension of an app that already has roles
//                          says nothing about them in its spec, and the document is where a reviewer is told what they are. It states what it read, so it is
//                          strict where verify is lenient: see below.
//
// What the document reads must be an ANSWER, never a guess.
//   * The app is looked up in the SAVED layer - `resolveArtifact('app', { uniqueName })`, the SDK's own lookup, which the teardown deletes an app by and which finds
//     a draft (engine/features/app/sitemap-pages.js neverPublishedNavigation) - and not by the published-layer probe the build and verify make (`findArtifact`, `queryRecords`): an
//     app that was saved and never published has no published row, and "does not exist yet" is a statement about the environment that probe cannot make. An app is
//     absent only when the saved layer, which holds the published apps too, has none.
//   * The roles are read through collectionRows (engine/managed/app-components.js), the plugin's one reader of a paged collection: a refusal, an answer that is no list, a link
//     that is no link and a page that repeats are each an error, never a shorter list, and the continuation is followed to its end. Every row must then name a role.
//     Only a list with nothing in it says the app has no role; a draft whose roles the platform will not read (HTTP 404 by id for an app with no published row), a
//     refused read and a malformed answer are each "unreadable" - which the document words as "not checked".
//
// The relationship is read directly (`GET /appmodules(<id>)/appmoduleroles_association`): the SDK has associate and disassociate helpers for it
// and no modeled read.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appmodule
//      https://learn.microsoft.com/en-us/power-apps/maker/model-driven-apps/share-model-driven-app
const { odataLit } = require('../../contract/odata.js');
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
const { compareText } = require('../../contract/compare-text.js');
const { collectionRows, prepareReads: prepareComponentReads } = require('../../managed/app-components.js');
const { foldPages, nextLinkOf, deferredFold, pagedReader } = require('../../managed/later-pages.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { diagnosticText } = require('../../contract/token-shapes.js');
const { lazyFunctions, PREPARE } = require('../../support/lazy-functions.js'); const { familiesOf, [PREPARE]: loadFamilies } = lazyFunctions(() => require('../../support/sdk-families.js')); // the SDK's members where the SDK places them

// A failure as the one line a caller shows: the message, cut at 200 characters (an error text can carry a whole response body).
const reasonOf = (err) => ((err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'read failed');
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The association rows of an app, with the role columns in `select` (the navigation property answers role rows).
const associationPath = (appId, select) => `/appmodules(${appId})/appmoduleroles_association?$select=${select.join(',')}`;

// Whether the app `appId` has the role `roleId`, for the build, which asks when the service refused the link (build/writer/security.js). Read from
// the role's side in the SAVED layer: a link is in both layers as soon as it is made, but an app that was never published is named by the saved
// one alone (live-verified). The app itself must be among the apps that come back: an account that may not see it gets a shorter list and no
// mark that it is one, so "not there" is never more than "not proved". Unlike the readers below it throws what it cannot read.
async function appHasRole(sdk, appId, roleId) {
  const rows = await collectionRows(requestClientOf(sdk), `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid&$filter=appmoduleroles_association/any(x:x/roleid eq ${odataGuid(roleId)})`, `the apps of the role ${roleId}`);
  const app = String(appId).toLowerCase();
  return rows.some((row) => String(row && row.appmoduleid).toLowerCase() === app);
}

// Resolve the app module id from its unique name, in the published layer. Undefined when there is no such app there. `{ query }`
// (optional) is the record read to send with - a verify reader's single-flighted read; without it, the SDK's records family's own.
async function appIdFor(sdk, appUnique, { query } = {}) {
  const rows = typeof query === 'function'
    ? await query('appmodule', { select: ['appmoduleid'], filter: `uniquename eq '${odataLit(appUnique)}'`, top: 1 })
    : await familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid'], filter: `uniquename eq '${odataLit(appUnique)}'`, top: 1 });
  return rows && rows[0] && rows[0].appmoduleid;
}

// verify's view: the ids of the roles the deployed app has, lower-cased, so verify proves the app<->role rows the launcher uses rather than inferring
// access from a role's existence or from the build's result. { ok: true, roleIds, incomplete? } | { ok: false, reason }. Unchanged from before the design document read the
// same relationship - including what it makes of an answer that carries no list - and kept apart from appRolesOf's strictness on purpose.
// The first page is read and judged exactly as it always was; a role the service puts on a LATER page (an app with many roles, or a small
// page size) is read too, inside the Web API root (managed/later-pages.js foldPages) - reading the first page alone reported such a role
// "not associated" although it is. A later page that cannot be read keeps every id already read and adds `incomplete` (why): a role
// among them is associated, as it was before the later pages were read; verify says the list could not be read in full for one that
// is not, and still fails that check, the safe side. `incomplete` is on the answer only when the list is. Every page is read, and a
// row whose id cannot be read fails the read only after the last one, as when every page was gathered before an id was looked at.
// Called by a membership read (roleMembership, below), `this` names the one role it looks for: every row is read and its id made exactly
// as above, but only whether that role was among them is kept, so the answer holds that role or nothing instead of every id read. A
// public call's `this` names no role (only this file can stamp one), so it reads the whole list as it always did.
async function appRoleIdsFor(sdk, appUnique, { query } = {}) {
  try {
    const appId = await appIdFor(sdk, appUnique, { query });
    if (!appId) return { ok: false, reason: `app '${appUnique}' could not be resolved` };
    if (!requestClientOf(sdk) || typeof requestClientOf(sdk).get !== 'function') return { ok: false, reason: 'SDK dataverse reader is unavailable' };
    // One reader for every page: a read-only session's chain makes them one logical call, the identity its links may be followed by.
    const client = pagedReader(requestClientOf(sdk));
    const path = associationPath(appId, ['roleid']);
    const roleIds = [];
    const target = RoleTarget.of(this);
    let found = false;
    // Each id is made after a match too: a later row whose id cannot be made still fails the read, as it did when every id was kept.
    const folder = deferredFold((r) => {
      const id = r && r.roleid;
      if (!id) return;
      const lower = String(id).toLowerCase();
      if (target === undefined) roleIds.push(lower);
      else if (lower === target) found = true;
    });
    let res = await client.get(path);
    if (!res || res.status < 200 || res.status >= 300) return { ok: false, reason: `HTTP ${res && res.status}` };
    // `.map` on this very expression, as before: an answer whose value is no list must keep failing with the TypeError verify has
    // always reported, and V8 words that error by the expression it was called on.
    ((res.body && res.body.value) || []).map(folder.fold);
    const link = nextLinkOf(res.body);
    res = undefined; // the first page is let go before the next one is asked for
    const incomplete = await foldPages(client, path, link, 'the association rows', folder.fold);
    if (folder.failed) throw folder.error;
    if (found) roleIds.push(target);
    return { ok: true, roleIds, ...(incomplete ? { incomplete } : {}) };
  } catch (err) {
    return { ok: false, reason: reasonOf(err) };
  }
}

// verify's read of whether ONE role is associated with the app, for a spec with a single persona (engine/verify/security-checks.js):
// appRoleIdsFor's read, its requests and its answers, holding at most that role's id - an app with hundreds of thousands of role rows
// no longer costs a verify every id. Only the standalone verify reads this way (engine/verify/verify-run.js admits the reader it makes);
// the reader handed out by verify-model-app.js readerFor, the build's inline verify, any other reader, and the standalone verify's own
// reader once its appRoleIds was replaced, read the whole list through whatever appRoleIds they carry.
// Held in private class fields stamped on the objects (the idiom of engine/context/request-scope.js, which says why): a field is no
// property of the reader, a spread or a reflection of it finds nothing, an object made from it does not inherit it, and only this
// file reads it - so a reader is admitted by its identity and the read it was made with, never by a member it carries or a flag passed.
class Stamp {
  constructor(target) { return target; }
}
// a membership read's receiver -> the role it looks for, in lower case
class RoleTarget extends Stamp {
  #role;
  constructor(target, role) { super(target); this.#role = role; }
  static of(target) { return target !== null && typeof target === 'object' && #role in target ? target.#role : undefined; }
}
// a verify reader -> the whole-list read it was made with, its membership read, and whether the standalone verify admitted it
class RoleMembership extends Stamp {
  #list;
  #read;
  #admitted = false;
  constructor(reader, list, read) { super(reader); this.#list = list; this.#read = read; }
  static admit(reader) { if (RoleMembership.stamped(reader)) reader.#admitted = true; return reader; }
  // The membership read stands in for the reader's appRoleIds only while that is still the read it was made with: verify's
  // environment hands its verifySpec this very reader, and one that replaced, wrapped or redefined appRoleIds on it is read through
  // what it put there, as before. The brand is checked first, so nothing is asked of an object that is no reader (a Proxy has no
  // brand); the own descriptor is then read rather than the property, so no getter runs that the whole-list call would not run.
  static readOf(reader) {
    if (!RoleMembership.stamped(reader) || !reader.#admitted) return null;
    const own = Object.getOwnPropertyDescriptor(reader, 'appRoleIds');
    return own && own.value === reader.#list ? reader.#read : null;
  }
  static stamped(reader) { return reader !== null && typeof reader === 'object' && #read in reader; }
}
// Internal to the engine. Any module in the process can stamp and admit an object; what that object then reads instead of its
// appRoleIds is this file's own whole-list read over the same arguments, which stamp itself puts on it, held to the same role. So an
// admission made from outside verify-run.js can change only how many ids are held, never a request or a finding.
const roleMembership = Object.freeze({
  // engine/verify/verify-reader.js: every reader it makes, with the app lookup its appRoleIds sends. The reader's appRoleIds is made
  // here, beside its membership read, so the two read the same app over the same SDK and the same scheduled query.
  stamp(reader, sdk, appUnique, query) {
    const list = ({ appRoleIds: () => appRoleIdsFor(sdk, appUnique, { query }) }).appRoleIds;
    new RoleMembership(reader, list, (role) => appRoleIdsFor.call(new RoleTarget({}, String(role).toLowerCase()), sdk, appUnique, { query })); // eslint-disable-line no-new
    reader.appRoleIds = list;
    return reader;
  },
  // engine/verify/verify-run.js: the reader the standalone verify makes and reads through.
  admit: (reader) => RoleMembership.admit(reader),
  // The read `role => Promise<{ ok: true, roleIds: [role] | [], incomplete? } | { ok: false, reason }>` of an admitted reader, else null.
  of: (reader) => RoleMembership.readOf(reader),
});

/**
 * The managed download's view (engine/features/app/persona-restore.js): the same ids as appRoleIdsFor, read the strict way, because there the answer is not a check
 * but a value WRITTEN into the spec - a role missing from it becomes `appAccess: false`, and a build from that spec dissociates the role from the app.
 * So the rows come through collectionRows (every page, a malformed or refused answer an error) and every row must name a role by a GUID; anything
 * less is { ok: false, reason }, never a shorter list. appRoleIdsFor keeps its lenient contract for verify, where a short list fails safe.
 *   { ok: true, roleIds } (lower-case, braces stripped) | { ok: false, reason }
 */
async function appRoleIdsComplete(sdk, appUnique) {
  try {
    const appId = await appIdFor(sdk, appUnique);
    if (!appId) return { ok: false, reason: `app '${appUnique}' could not be resolved` };
    if (!requestClientOf(sdk) || typeof requestClientOf(sdk).get !== 'function') return { ok: false, reason: 'SDK dataverse reader is unavailable' };
    const rows = await collectionRows(requestClientOf(sdk), associationPath(appId, ['roleid']), 'the association rows');
    const roleIds = [];
    for (const row of rows) {
      const id = row && typeof row.roleid === 'string' ? row.roleid.trim().toLowerCase().replace(/^\{|\}$/g, '') : '';
      if (!GUID_RE.test(id)) return { ok: false, reason: 'an association row names no role' };
      roleIds.push(id);
    }
    return { ok: true, roleIds };
  } catch (err) {
    return { ok: false, reason: reasonOf(err) };
  }
}

/**
 * The roles associated with the app `appUnique`, as the environment holds them now.
 *   { state: 'read', appUnique, appId, roles: [{ roleId, name, managed }] }   `roles` by name (engine/contract/compare-text.js), then id: the same order on every run
 *   { state: 'absent', appUnique }                                            neither layer has an app of that unique name, so a build creates it
 *   { state: 'unreadable', appUnique, reason }                                the app or its roles could not be read: nothing is known about them
 * `reason` is `HTTP <status>` for a refusal and the error's own words otherwise. A role with no name is listed with the empty one; a row with no role id is not a
 * role, and an answer that holds one is unreadable.
 * @param {object} sdk the bundled SDK (host/maker-sdk.js)
 * @param {string} appUnique the app's unique name
 */
async function appRolesOf(sdk, appUnique) {
  const unreadable = (reason) => ({ state: 'unreadable', appUnique, reason });
  try {
    if (typeof familiesOf(sdk).discovery.resolveArtifact !== 'function') return unreadable('the SDK has no app lookup');
    const found = await familiesOf(sdk).discovery.resolveArtifact('app', { uniqueName: appUnique });
    if (!Array.isArray(found)) return unreadable('the app lookup answered no list');
    if (!found.length) return { state: 'absent', appUnique };
    const appId = found[0] && typeof found[0].id === 'string' ? found[0].id.trim() : '';
    if (!appId) return unreadable('the app lookup answered a row with no id');
    if (!requestClientOf(sdk) || typeof requestClientOf(sdk).get !== 'function') return unreadable('SDK dataverse reader is unavailable');
    const rows = await collectionRows(requestClientOf(sdk), associationPath(appId, ['roleid', 'name', 'ismanaged']), 'the association rows');
    const roles = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || typeof row.roleid !== 'string' || !row.roleid) return unreadable('an association row names no role');
      roles.push({ roleId: row.roleid.toLowerCase(), name: typeof row.name === 'string' ? row.name : '', managed: row.ismanaged === true });
    }
    roles.sort((a, b) => compareText(a.name, b.name) || compareText(a.roleId, b.roleId));
    return { state: 'read', appUnique, appId, roles };
  } catch (err) {
    return unreadable(err && err.statusCode ? `HTTP ${err.statusCode}` : reasonOf(err));
  }
}

// Loads the family selector this file takes lazily (and the files its reads reach), ahead of a read's first call, so the read loads nothing
// while it runs: an entry that hands a read out calls it when the read is acquired (engine/support/lazy-functions.js PREPARE).
function prepareReads() { loadFamilies(); prepareComponentReads(); }

module.exports = { appHasRole, appIdFor, appRoleIdsFor, appRoleIdsComplete, appRolesOf, prepareReads, roleMembership };
