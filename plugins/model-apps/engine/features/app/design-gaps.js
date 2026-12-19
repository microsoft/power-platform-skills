'use strict';
// The design gaps model-app-plan.md calls out, returned as data beside the document (spec.render, view 'doc'), so a caller can
// surface them in chat rather than leaving them buried in a file the user may not open. Kept apart from the renderer
// (spec-doc.js) because the renderer's contract is "markdown in one string"; these are what the caller is told.
// Shape-guarded for the same reason the renderer is: this runs against work-in-progress specs during authoring, and it must
// not be the thing that crashes the flow.
//
// PURE: no I/O. What the environment said about the app's roles arrives as `opts.appAccess`, read by the host.

const { appAccessModel, roleGrantRefusals, uncoveredTables, uncoveredTablesWarning } = require('../../contract/app-access.js');

// `opts` is what the renderer was given: { envUrl, appAccess } - `appAccess` the answer of a read of the environment (the
// host's environment.readAppAccess), absent without an environment.
function designGaps(spec, opts = {}) {
  const out = [];
  const s = spec && typeof spec === 'object' ? spec : {};
  const personas = Array.isArray(s.personas) ? s.personas.filter((p) => p && typeof p === 'object') : [];
  const jobs = personas.flatMap((p) => (Array.isArray(p.jobs) ? p.jobs : [])
    .filter((j) => j && typeof j === 'object')
    .map((j) => ({ persona: p.persona, job: j })));
  if (!jobs.length) {
    // What is true of the spec - it records no jobs and, with no personas, authors no role - and not what the deployed app does: who can open it is decided
    // by the roles associated with it (contract/app-access.js), which a spec that authors none leaves as they are.
    out.push(personas.length
      ? 'no jobs-to-be-done captured (the personas declare no jobs) \u2014 the app has no recorded purpose'
      : 'no jobs-to-be-done captured (personas[] is empty) \u2014 the app has no recorded purpose, and this spec authors no security role, so it does not say who can open the app');
  }
  const unmapped = jobs.filter(({ job }) => !(Array.isArray(job.surfaces) && job.surfaces.length));
  if (unmapped.length) {
    out.push(`${unmapped.length} job(s) not mapped to a surface: ${unmapped.map(({ persona, job }) => `${persona} \u2192 ${job.name}`).join('; ')}`);
  }
  if (!(Array.isArray(s.pages) && s.pages.length)) {
    out.push('no generative pages \u2014 per the genpage-first policy, overview/dashboard/analytics/wizard surfaces should be pages');
  }
  const undescribed = (Array.isArray(s.entities) ? s.entities : [])
    .filter((e) => e && typeof e === 'object' && !e.existing && (e.vectorIcon || e.icon)
      && !(typeof e.iconDescription === 'string' && e.iconDescription.trim()))
    .map((e) => e.schemaName || '?');
  if (undescribed.length) {
    out.push(`${undescribed.length} table icon(s) have no description (${undescribed.join(', ')}) \u2014 the user cannot approve an icon they cannot picture`);
  }
  const withoutAccess = uncoveredTables(s);
  if (withoutAccess.length) out.push(uncoveredTablesWarning(withoutAccess));
  // A roleGrants[] entry that does not name exactly one role, in the words lint-app-spec.js reports it in (roleGrantRefusals): the build
  // refuses the spec, and the document shows the entry as that refusal rather than as a grant.
  for (const { messages } of roleGrantRefusals(s)) out.push(...messages);

  // What the environment said (--env), from the same model the document is written from. The administrator-only conclusion is drawn here, and only here, on that
  // evidence: the app has no role (or does not exist yet) AND no persona of this spec gets it - a persona that opts out (`appAccess: false`) is a role the build
  // does not associate.
  const model = appAccessModel(s, opts && opts.appAccess);
  const where = opts && typeof opts.envUrl === 'string' && opts.envUrl.trim() ? opts.envUrl.trim() : 'the environment';
  const app = model.appUnique ? `app '${model.appUnique}'` : 'the app';
  const noPersonaGetsApp = model.personas.gets.length === 0;
  if (model.state === 'unreadable') {
    out.push(`the roles associated with ${app} could not be read from ${where} (${model.reason}) \u2014 who can open it was not checked`);
  } else if (model.state === 'absent' && noPersonaGetsApp) {
    out.push(`${app} does not exist in ${where} yet and this spec associates no role with it, so once built it opens only for administrators and other makers until a role is associated with it`);
  } else if (model.state === 'read') {
    if (!model.roles.length && noPersonaGetsApp) {
      out.push(`${app} exists in ${where} with no role associated with it, so only administrators and other makers can open it, and this spec associates none with it`);
    }
    // A grant whose role is certainly not among the app's. One that names only a name and has a role of that name among them is not said: which role it is cannot be told.
    for (const grant of model.grants) {
      if (grant.status === 'not-associated') {
        out.push(`roleGrants[] role "${grant.label}" is not among the roles associated with ${app}, so its users get the privileges but may not be able to open the app`);
      }
    }
  }
  return out;
}

module.exports = { designGaps };
