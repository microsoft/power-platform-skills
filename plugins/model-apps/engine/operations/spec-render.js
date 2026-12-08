'use strict';
// spec.render — the read-only views of an App Spec a person reviews while authoring:
//   app  — the whole-app ASCII preview (features/app/preview.js; the preview-app.js command);
//   form — the form wireframes (features/forms/preview.js; preview-form.js), only for a structurally valid spec, since the renderer
//          assumes the contract;
//   doc  — the design document markdown (features/app/spec-doc.js) and the design gaps it calls out (features/app/design-gaps.js;
//          write-app-spec-doc.js). With `envUrl` it also reads,
//          read-only, which roles the app has there — the one view that needs the environment.
// Writing the document to a file is the caller's business: the engine returns text. A spec the app or doc view cannot draw, and that is
// not structurally valid, is answered SPEC_INVALID with the validator's errors, as the form view answers one (see run).
//
// Under safe diagnostics the read's evidence is projected BEFORE the document is drawn (safeAppAccess), so the markdown and the gaps
// are drawn from authored and engine-owned values only — the rendered text is never filtered afterwards.

const { R } = require('../contract/result-schema.js');
const { APP_ACCESS_STATES } = require('../contract/result-registries.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { isPluginVersion } = require('../contract/app-spec-data.js'); // loaded with the engine (services.js), so not lazily
const { renderAppPreview } = lazyFunctions(() => require('../features/app/preview.js'));
const { renderForms } = lazyFunctions(() => require('../features/forms/preview.js'));
const { renderAppSpecDoc } = lazyFunctions(() => require('../features/app/spec-doc.js'));
const { designGaps } = lazyFunctions(() => require('../features/app/design-gaps.js'));

const VIEWS = Object.freeze(['app', 'form', 'doc']);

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

module.exports = {
  id: 'spec.render',
  summary: 'Render an App Spec for review: the whole-app preview, form wireframes, or the design document.',
  mutates: false,
  capabilities: [],
  conditionalCapabilities: [{ capability: 'environment', when: 'view is doc and envUrl is given', applies: (input) => input.view === 'doc' && input.envUrl !== undefined }],
  // The same input is also a profile cell (contract/request-policy.js OPERATION_VARIANTS): a caller-named environment is a local
  // seam, which a profile can refuse whatever its host supplies.
  variants: [{ id: 'spec.render.envUrl', when: 'view is doc and envUrl is given', applies: (input) => input.view === 'doc' && input.envUrl !== undefined }],
  // The method run() calls on the environment's port, when it needs that port.
  calls: { environment: ['readAppAccess'] },
  // Only the form view judges the spec (its structural gate needs the host's URL parser and the running version, services.js); the
  // app and doc views draw any spec, so they are offered, and run, without them.
  services: [],
  conditionalServices: [{ services: ['url', 'facts'], when: 'view is form', applies: (input) => input.view === 'form' }],
  // The views beyond its ports and services: the failure helper (with CODES) for a spec it cannot draw, and the diagnostics level.
  uses: ['failure', 'safe'],
  // The run's tokens go to the environment's port, so only a doc run with an envUrl does credential work (bindings.js usesTokens).
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['spec', 'view'],
    properties: {
      spec: { type: 'any', description: 'the App Spec as read from app-spec.json (a legacy spec is migrated first)' },
      view: { type: 'string', enum: VIEWS, description: 'app (whole-app preview), form (form wireframes) or doc (design document)' },
      entity: { type: 'string', description: 'form view only: the table whose forms to draw (default: every form)' },
      envUrl: { type: 'string', description: 'doc view only: the environment whose app roles to read and label the document with' },
    },
  },
  // The two options that do not apply to the chosen view are a misshapen request, decided from the snapshot alone, before any port,
  // binding, redactor or token is read (create-with-profile.js admit). The refusal keeps the wording the command line has always
  // printed under full diagnostics; under safe ones it is the finding. At most one is reported, the first, as before.
  admit(input) {
    if (input.view !== 'form' && input.entity !== undefined) return { message: `'entity' applies to the form view only`, findings: [{ code: 'not-applicable', path: ['entity'] }] };
    if (input.view !== 'doc' && input.envUrl !== undefined) return { message: `'envUrl' applies to the doc view only`, findings: [{ code: 'not-applicable', path: ['envUrl'] }] };
    return [];
  },
  // `input` is the engine's frozen snapshot. The migration, the validator and the renderers only read a spec, so a view drawn from
  // the spec alone reads it as it is: a second copy of a large spec would only double what the run holds. A doc view with an
  // environment hands the spec to the environment's port, which is handed, as it always was, a mutable copy the whole view reads,
  // so what the port writes into it is its own and the document reads it as before. The answer is the caller's own either way
  // (snapshot.js `copy.owned`). `facts` are the engine services' (the structural gate before the wireframes judges URLs with the
  // host's parser).
  async run({ input, ports, facts, failure, CODES, tokens, copy, safe = false }) {
    const shared = !(input.view === 'doc' && input.envUrl);
    // A spec a renderer (or the migration) cannot draw is the spec's fault when the structural gate refuses it: answered SPEC_INVALID with
    // the gate's errors (findings under safe diagnostics), as the form view answers it, rather than as a TypeError met inside a renderer.
    // A spec the gate passes that still cannot be drawn is the renderer's defect, and its throw is the dispatcher's, as before; so is a
    // gate that itself throws. Only the drawing is judged so: the environment's read in the doc view is a port's, and its failure its own.
    // The gate is asked with stand-in facts that pass every URL and the spec's own version floor: these views need no services, so the
    // run may hold neither a URL parser nor the plugin's version, and without them the gate refuses every URL and every floor (fail
    // closed) — errors that say nothing about why the drawing failed, and would call a renderer's defect on a valid spec SPEC_INVALID.
    const standIn = (judged) => ({
      parseUrl: () => ({ protocol: 'https:', hostname: '' }),
      pluginVersion: judged !== null && typeof judged === 'object' && isPluginVersion(judged.minimumPluginVersion) ? judged.minimumPluginVersion : null,
    });
    const undrawable = (thrown, judged) => {
      let validation;
      try {
        validation = validateAppSpec(judged, { profile: 'structural' }, standIn(judged));
      } catch {
        throw thrown;
      }
      if (validation.ok) throw thrown;
      return failure(CODES.SPEC_INVALID, 'the App Spec is not structurally valid, so this view cannot be drawn', { details: { errors: validation.errors } });
    };
    let spec;
    try {
      spec = migrateAppSpec(shared ? input.spec : copy(input.spec));
    } catch (thrown) {
      return undrawable(thrown, input.spec);
    }
    if (input.view === 'app') {
      let text;
      try {
        text = renderAppPreview(spec);
      } catch (thrown) {
        return undrawable(thrown, spec);
      }
      return copy.owned({ view: 'app', text });
    }
    if (input.view === 'form') {
      const validation = validateAppSpec(spec, { profile: 'structural' }, facts);
      if (!validation.ok) {
        return failure(CODES.SPEC_INVALID, 'the App Spec is not structurally valid, so its forms cannot be drawn', { details: { errors: validation.errors } });
      }
      return copy.owned({ view: 'form', text: renderForms(spec, input.entity) });
    }
    // The run's tokens go along only when the host gave the engine a token source (the dispatcher); a CLI shim's call is unchanged.
    const read = input.envUrl ? await ports.environment.readAppAccess(input.envUrl, spec, ...(tokens ? [{ tokens }] : [])) : undefined;
    let drawn;
    try {
      drawn = renderDoc(spec, input.envUrl, read, safe);
    } catch (thrown) {
      return undrawable(thrown, spec);
    }
    return copy.owned({ view: 'doc', markdown: drawn.markdown, gaps: drawn.gaps });
  },
  // The answer (result-schema.js): what the renderer drew from the spec — and, under safe diagnostics, from the projected evidence
  // only — is authored text, kept whole.
  result: R.object({
    view: R.engine(VIEWS),
    text: R.authored,
    markdown: R.authored,
    gaps: R.list(R.authored),
  }),
  VIEWS,
  safeAppAccess,
  renderDoc,
  SAFE_WORDS,
};
