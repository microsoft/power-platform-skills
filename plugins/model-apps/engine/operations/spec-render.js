'use strict';
// spec.render - the read-only views of an App Spec a person reviews while authoring:
//   app  - the whole-app ASCII preview (features/app/preview.js; the preview-app.js command);
//   form - the form wireframes (features/forms/preview.js; preview-form.js), only for a structurally valid spec, since the renderer
//          assumes the contract;
//   doc  - the design document markdown (features/app/spec-doc.js) and the design gaps it calls out (features/app/design-gaps.js;
//          write-app-spec-doc.js). With `envUrl` it also reads,
//          read-only, which roles the app has there - the one view that needs the environment. With `envLabel` it only NAMES an
//          environment, in the same words, and reads nothing.
// Where the profile refuses part of a spec, each view's answer also lists what a build of this one would be refused for (`unsupported`).
// Writing the document to a file is the caller's business: the engine returns text. A spec the app or doc view cannot draw, and that is
// not structurally valid, is answered SPEC_INVALID with the validator's errors, as the form view answers one (see run).
//
// Under safe diagnostics the read's evidence is projected BEFORE the document is drawn (safeAppAccess), so the markdown and the gaps
// are drawn from authored and engine-owned values only - the rendered text is never filtered afterwards.

const { R } = require('../contract/result-schema.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { migrateAppSpec, validateAppSpec } = lazyFunctions(() => require('../contract/app-spec.js'));
const { isPluginVersion } = require('../contract/app-spec-data.js'); // loaded with the engine (services.js), so not lazily
const { renderAppPreview } = lazyFunctions(() => require('../features/app/preview.js'));
const { renderForms } = lazyFunctions(() => require('../features/forms/preview.js'));
// The doc view, drawn as spec.writeDoc draws it (shared/doc-view.js holds it, with the two renderers it loads at its first call).
const { renderDoc, safeAppAccess, SAFE_WORDS } = require('./shared/doc-view.js');

const VIEWS = Object.freeze(['app', 'form', 'doc']);
// Which option goes with which view, as data: admit() below judges by it, and the schema a host reads is made from it (operations/registry.js
// inputRules).
const INPUT_RULES = Object.freeze([
  Object.freeze({ input: 'entity', by: 'view', is: 'form' }),
  Object.freeze({ input: 'envUrl', by: 'view', is: 'doc' }),
  Object.freeze({ input: 'envLabel', by: 'view', is: 'doc', without: 'envUrl' }),
]);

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
  // The views beyond its ports and services: the failure helper (with CODES) for a spec it cannot draw, the diagnostics level, and
  // the early check, where the profile refuses part of a spec (bindings.js).
  uses: ['failure', 'safe', 'unsupported'],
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
      envLabel: { type: 'string', description: 'doc view only: the environment to label the document with, as text; nothing is read from it' },
    },
  },
  // The command line labels its document with the environment it reads (--env), so only a hosted engine takes a label alone.
  hostedInputs: ['envLabel'],
  // An option that does not apply to the chosen view, or a label beside the environment that labels the document, is a misshapen request, decided from the snapshot alone, before any port,
  // binding, redactor or token is read (create-with-profile.js admit). The refusal keeps the wording the command line has always
  // printed under full diagnostics; under safe ones it is the finding. At most one is reported, the first, as before.
  inputRules: INPUT_RULES,
  admit(input) {
    const broken = INPUT_RULES.find(({ input: name, by, is, without }) => input[name] !== undefined && (input[by] !== is || (without !== undefined && input[without] !== undefined)));
    if (!broken) return [];
    const { input: name, by, is, without } = broken;
    return { message: `'${name}' applies to the ${is} ${by} only${without === undefined ? '' : `, and not beside '${without}'`}`, findings: [{ code: 'not-applicable', path: [name] }] };
  },
  // `input` is the engine's frozen snapshot. The migration, the validator and the renderers only read a spec, so a view drawn from
  // the spec alone reads it as it is: a second copy of a large spec would only double what the run holds. A doc view with an
  // environment hands the spec to the environment's port, which is handed, as it always was, a mutable copy the whole view reads,
  // so what the port writes into it is its own and the document reads it as before. The answer is the caller's own either way
  // (snapshot.js `copy.owned`). `facts` are the engine services' (the structural gate before the wireframes judges URLs with the
  // host's parser).
  async run({ input, ports, facts, failure, CODES, tokens, copy, unsupported, safe = false }) {
    const answered = (drawn) => copy.owned(unsupported ? { ...drawn, unsupported: unsupported() } : drawn);
    const shared = !(input.view === 'doc' && input.envUrl);
    // A spec a renderer (or the migration) cannot draw is the spec's fault when the structural gate refuses it: answered SPEC_INVALID with
    // the gate's errors (findings under safe diagnostics), as the form view answers it, rather than as a TypeError met inside a renderer.
    // A spec the gate passes that still cannot be drawn is the renderer's defect, and its throw is the dispatcher's, as before; so is a
    // gate that itself throws. Only the drawing is judged so: the environment's read in the doc view is a port's, and its failure its own.
    // The gate is asked with stand-in facts that pass every URL and the spec's own version floor: these views need no services, so the
    // run may hold neither a URL parser nor the plugin's version, and without them the gate refuses every URL and every floor (fail
    // closed) - errors that say nothing about why the drawing failed, and would call a renderer's defect on a valid spec SPEC_INVALID.
    // A hosted run's trace goes along: without it the gate's errors read as somebody else's, and the author is told that the spec may be right.
    const standIn = (judged) => ({
      ...(facts && facts.trace ? { trace: facts.trace } : {}),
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
      return answered({ view: 'app', text });
    }
    if (input.view === 'form') {
      const validation = validateAppSpec(spec, { profile: 'structural' }, facts);
      if (!validation.ok) {
        return failure(CODES.SPEC_INVALID, 'the App Spec is not structurally valid, so its forms cannot be drawn', { details: { errors: validation.errors } });
      }
      return answered({ view: 'form', text: renderForms(spec, input.entity) });
    }
    // The run's tokens go along only when the host gave the engine a token source (the dispatcher); a CLI shim's call is unchanged.
    const read = input.envUrl ? await ports.environment.readAppAccess(input.envUrl, spec, ...(tokens ? [{ tokens }] : [])) : undefined;
    let drawn;
    try {
      // The label takes the place the URL has in the document's words, with no read behind it (`read` is then undefined): the document
      // says the roles were not read, as it does without an environment.
      drawn = renderDoc(spec, input.envLabel === undefined ? input.envUrl : input.envLabel, read, safe);
    } catch (thrown) {
      return undrawable(thrown, spec);
    }
    return answered({ view: 'doc', markdown: drawn.markdown, gaps: drawn.gaps });
  },
  // The answer (result-schema.js): what the renderer drew from the spec - and, under safe diagnostics, from the projected evidence
  // only - is authored text, kept whole.
  result: R.object({
    view: R.engine(VIEWS),
    text: R.authored,
    markdown: R.authored,
    gaps: R.list(R.authored),
  }, { always: ['view'], only: { by: 'view', of: { app: ['text'], form: ['text'], doc: ['markdown', 'gaps'] } } }),
  VIEWS,
  safeAppAccess,
  renderDoc,
  SAFE_WORDS,
};
