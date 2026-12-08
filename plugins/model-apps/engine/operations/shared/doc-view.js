'use strict';
// The design document view of an App Spec, as spec.render's `doc` view and spec.writeDoc both draw it: the markdown
// (features/app/spec-doc.js) and the design gaps it calls out (features/app/design-gaps.js), and — under safe diagnostics — the
// projection of what the environment answered, made BEFORE the document is drawn, so the text is drawn from authored and
// engine-owned values only. Held here, in a file that is not an operation, because two operations draw it: an operation's file
// never requires another operation's. The two renderers load at the first call, as they did in spec-render.js; the generated index
// lists them among what each of the two operations loads before it runs (scripts/tests/helpers/operations-catalog.js).

const { APP_ACCESS_STATES } = require('../../contract/result-registries.js');
const { lazyFunctions } = require('../../support/lazy-functions.js');
const { renderAppSpecDoc } = lazyFunctions(() => require('../../features/app/spec-doc.js'));
const { designGaps } = lazyFunctions(() => require('../../features/app/design-gaps.js'));

// The fixed words a safe document says in place of what only the environment knows.
const SAFE_WORDS = Object.freeze({
  reason: 'the read did not succeed',
  role: 'a role this App Spec does not name',
  roleId: 'an id this App Spec does not state',
});
const own = (value, key) => {
  if (value === null || typeof value !== 'object') return undefined;
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d && 'value' in d ? d.value : undefined;
};
const filled = (v) => typeof v === 'string' && v.trim() !== '';
const lc = (v) => v.trim().toLowerCase();
const rows = (v) => (Array.isArray(v) ? Array.from({ length: Math.min(own(v, 'length') || 0, 10000) }, (_, i) => own(v, i)) : []);

// The app's unique name as the build derives it (engine/contract/app-unique-name.js): app.uniqueName verbatim, else the publisher prefix and
// the app's name, lower-case, letters, digits and '_' only. '' for a spec that names no app.
function specAppUnique(spec) {
  const app = own(spec, 'app');
  if (filled(own(app, 'uniqueName'))) return own(app, 'uniqueName');
  const prefix = own(own(spec, 'solution'), 'publisherPrefix');
  const name = own(app, 'name');
  return filled(prefix) && filled(name) ? `${prefix}_${name}`.replace(/[^a-z0-9_]/gi, '').toLowerCase() : '';
}

/**
 * What the design document may say of the environment's answer (engine/features/app/app-roles.js appRolesOf) under safe diagnostics:
 *   state      one of APP_ACCESS_STATES; anything else is not an answer (the document says the roles were not read)
 *   appUnique  the spec's own derivation, when the answer names that app; otherwise ''
 *   reason     a fixed sentence: the read's own reason is a reader's or a service's text
 *   roles      each row's roleId and name only when the spec itself states that id (a roleGrants[] roleId) or that name (a persona, a
 *              roleGrants[] role) — in the spec's spelling — and fixed words otherwise; `managed` as a Boolean. A row that is not an
 *              object or names no role is passed on empty, so the document says the answer named no role, as it would have.
 */
function safeAppAccess(spec, evidence) {
  const state = own(evidence, 'state');
  if (!APP_ACCESS_STATES.includes(state)) return undefined;
  const derived = specAppUnique(spec);
  const named = own(evidence, 'appUnique');
  const appUnique = derived && typeof named === 'string' && named.toLowerCase() === derived.toLowerCase() ? derived : '';
  if (state === 'absent') return { state, appUnique };
  if (state === 'unreadable') return { state, appUnique, reason: SAFE_WORDS.reason };
  const names = new Map();
  const ids = new Map();
  for (const p of rows(own(spec, 'personas'))) if (filled(own(p, 'persona'))) names.set(lc(own(p, 'persona')), own(p, 'persona').trim());
  for (const g of rows(own(spec, 'roleGrants'))) {
    if (filled(own(g, 'role'))) names.set(lc(own(g, 'role')), own(g, 'role').trim());
    if (filled(own(g, 'roleId'))) ids.set(lc(own(g, 'roleId')), own(g, 'roleId').trim());
  }
  const roles = own(evidence, 'roles');
  if (!Array.isArray(roles)) return { state, appUnique };
  return {
    state,
    appUnique,
    roles: rows(roles).map((r) => {
      const roleId = own(r, 'roleId');
      if (!filled(roleId)) return {};
      const name = own(r, 'name');
      return {
        roleId: ids.get(lc(roleId)) || SAFE_WORDS.roleId,
        name: typeof name === 'string' && name.trim() === '' ? '' : (filled(name) && names.get(lc(name))) || SAFE_WORDS.role,
        managed: own(r, 'managed') === true,
      };
    }),
  };
}

/**
 * The design document of a migrated spec and the gaps it calls out; with `envUrl`, labelled with it and saying what `read` — the
 * environment's answer of which roles the app has there — holds, projected first under safe diagnostics. spec.writeDoc draws the
 * same document, so both say the same of the same spec and the same answer.
 */
function renderDoc(spec, envUrl, read, safe) {
  const options = { envUrl };
  if (envUrl) options.appAccess = safe ? safeAppAccess(spec, read) : read;
  return { markdown: renderAppSpecDoc(spec, options), gaps: designGaps(spec, options) };
}

module.exports = { renderDoc, safeAppAccess, SAFE_WORDS };
