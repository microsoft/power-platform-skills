'use strict';
// Views and charts as the build writes them: their definitions, the label checks before a write, and the identity
// query a plan reads them by. Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { FORM_TYPE_CODE, labelText } = require('../../contract/app-spec.js');
const { entityByLogical } = require('../../contract/_graph.js');
// From the engine half directly: the library binding (host/entity-provision.js) re-exports these unchanged and binds Node defaults only to
// the provisioning calls, which this module does not make.
const { RESET_WORKSPACE, localizedLabelLcidsInSpec } = require('../../features/tables/entity-provision.js');
const { hasLabelUses, viewsForLabels, makeChoiceReader, makeGlobalChoiceReader, resolveViewFilterLabels, checkViewFilterLabelsBeforeBuild, describeProblems } = require('../../features/tables/filter-labels.js');
const { odataLit } = require('../../contract/odata.js');
const { RETRY, isTransientStatus, refusal, withCause, unsentDefaultView } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('./common.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them
const { ownValue } = require('../../support/own-keys.js');
const { normalizeFormId } = require('../../features/forms/form-lookup.js');

// --- phase builders (pure: spec -> SDK payloads) ---------------------------------------
// Build a saved-query def. `v.filters[]` adds rich conditions ({ attr, op, value?/values? });
// no-value operators (eq-userid, this-week, null, ...) omit the value, and in/not-in expand to a
// nested or/and group of eq/ne (the SDK's filter serializer is single-value per condition).
// Resolve the savedquery id a form sub-grid should embed. Preference order:
//   1. the view the sub-grid explicitly names (a custom view we built),
//   2. any custom view we built for the child entity,
//   3. the child entity's DEFAULT public view (Dataverse auto-creates one per table) - this is
//      what makes a sub-grid on an entity with no bespoke view (a common N:N case) work.
// Returns undefined only when even the default view can't be found (caller then skips the grid).
async function subgridViewId(provision, createdViews, spec, sg, childLogical) {
  // createdViews is keyed by `entity|name` (see the views build step). The sub-grid's view lives on the
  // CHILD entity, so scope the lookup to childLogical to avoid a same-named view on another entity.
  if (sg.view && createdViews[`${childLogical}|${sg.view}`]) return createdViews[`${childLogical}|${sg.view}`];
  const cv = (spec.views || []).find((v) => v.entity.toLowerCase() === childLogical);
  if (cv && createdViews[`${childLogical}|${cv.name}`]) return createdViews[`${childLogical}|${cv.name}`];
  const rows = await familiesOf(provision).records.queryRecords('savedquery', {
    select: ['savedqueryid', 'isdefault'],
    filter: `returnedtypecode eq '${odataLit(childLogical)}' and querytype eq 0`,
    top: 20,
  });
  const def = (rows || []).find((r) => r.isdefault) || (rows || [])[0];
  return def && def.savedqueryid;
}

// The edits the build makes to a view that already exists (reconcileView), as typed pointer edits over the copy it
// fetched: the fetched columns verbatim plus every spec column they lack, and the description. One function for the
// apply and for `--preview-push` (previewTargetOf), so the preview shows the change the apply would send, not the live
// view as it stands. Only columns and the description converge; an existing view's filters and sort are not reapplied.
//
// The description has two guards, both load-bearing (#496):
//   * only when the spec EXPLICITLY sets one (`viewDef` emits `description: v.description || ''`, so an unset
//     description is `''` - writing that would blank text a maker typed in the UI);
//   * only when it DIFFERS, so an ordinary rebuild issues no extra write.
// The `/columns` edit is always made; when it adds nothing, the copy still equals its snapshot (the SDK's diff is
// structural - engine/support/unsynced-edits.js), so the build pushes nothing and the preview says noChange.
function viewReconcileEdits(current, def) {
  const cur = current || {};
  const have = new Set((cur.columns || []).map((c) => String(c.name).toLowerCase()));
  const merged = (cur.columns || []).slice();
  for (const col of def.columns || []) {
    const n = String(col.name).toLowerCase();
    if (have.has(n)) continue;
    have.add(n);
    merged.push({ name: n, width: col.width || 100, order: merged.length });
  }
  const edits = [{ op: 'update', pointer: '/columns', value: merged }];
  const wantDescription = typeof def.description === 'string' ? def.description.trim() : '';
  if (wantDescription && wantDescription !== String(cur.description || '')) edits.push({ op: 'update', pointer: '/description', value: wantDescription });
  return edits;
}

// For a form description, write only over the last applied text; otherwise keep the maker's changes (a cleared description too).
// A live match confirms the spec's text without a write, even if an earlier build stopped before recording it.
//   live     what the fetched form holds: a string, none, or something else (a text per language, { "1033": "...", "1036": "..." }), which one
//            string would replace;
//   applied  the text last applied, none when that had none or nothing is recorded: the spec's then goes only to a form without a text.
// Compared by lines and without outer blanks: the service and an editor may hand back CRLF where the spec has LF.
const plainText = (text) => String(text === undefined || text === null ? '' : text).replace(/\r\n?/g, '\n').trim();
// Whether a stated text of a view, a form or the app stands without asking which languages are installed: an English build, and the account reads the spec's text
// already (`have`; of a form also the text last applied). So a build in an organization with English alone asks no more than it did, as for a dashboard
// (dashboards.js otherLanguagesIn). What that leaves: an English text changed in Power Apps, where the account of an English build reads another language that
// holds the spec's text, stays until the spec's own changes.
const textStands = (languageCode, text, ...have) => languageCode === 1033 && have.every((one) => plainText(one) === plainText(text));
function formDescriptionChange(def, live, applied) {
  const wanted = plainText(def.description);
  if (!wanted) return {};
  if (live !== undefined && live !== null && typeof live !== 'string') return { kept: 'is not one plain text (it holds several languages), and one text would replace them all' };
  if (plainText(live) === wanted) return { confirmed: def.description.trim() };
  if (plainText(live) === plainText(applied)) return { write: def.description.trim() };
  return { kept: 'is neither the spec\'s nor the one last built from this workspace' };
}

// Prefer the recorded text for the resolved form. Legacy snapshots only knew the spec: match its table, name and type,
// but do not borrow a different pin's description, even when the name is unique in that snapshot.
function appliedFormDescription(baseline, def, formId = def.formId) {
  const id = normalizeFormId(formId);
  const { FORM_DESCRIPTIONS } = require('../../state/deployed-baseline.js');
  const descriptions = ownValue(baseline, FORM_DESCRIPTIONS);
  if (descriptions) {
    const text = ownValue(descriptions, id);
    return typeof text === 'string' ? text : undefined;
  }
  const form = appliedForm(baseline, def, id);
  return form && form.description;
}

// The form of the spec last applied from this folder that `def` is, or undefined: by its table, name and type, and never one pinned to another row.
function appliedForm(baseline, def, formId) {
  const id = normalizeFormId(formId);
  const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const named = ((baseline && Array.isArray(baseline.forms) && baseline.forms) || []).filter((f) => f && same(f.entity, def.entityLogicalName)
    && same(f.name || `${f.entity} form`, def.name) && same(f.formType || 'Main', def.formType || 'Main'));
  const found = named.length > 1 ? named.filter((f) => normalizeFormId(f.formId) === id) : named.filter((f) => !id || !f.formId || normalizeFormId(f.formId) === id);
  return found.length === 1 ? found[0] : undefined;
}

// The raw-client readers every view-label check shares. `read` is null with no client to ask (a test double), and
// every check then does what it did before there was one.
function viewLabelReaders(spec, provision) {
  const client = provision && requestClientOf(provision);
  const languageCode = spec && spec.languageCode;
  return { read: makeChoiceReader({ client, languageCode }), readGlobalChoice: makeGlobalChoiceReader({ client, languageCode }) };
}

// What the build says of a view that already exists whose spec filters on a label that names no option: `reconcileView`
// never reapplies an existing view's filters, so nothing stops - but verify reads the spec's label, and will report it.
// The dry run says the same, so the user hears it before the apply rather than from `--verify`.
const existingViewLabelNote = (p) => {
  // `ambiguous` is a label that names several options; anything else is one that names none. The first sentence says which, so the
  // reason that follows (the numbers the label sits on, or the refusal of the spec's own number) is not left to contradict it.
  const what = p.reason === 'ambiguous'
    ? `"${p.label}" names more than one option of ${p.entity}.${p.attr} (${(p.values || []).join(', ')})`
    : `"${p.label}" is not an option of ${p.entity}.${p.attr}`;
  return `view "${p.view}" (${p.entity}) already exists, so its filters are left as they are \u2014 but ${what}, and verify will report that.${p.refusal ? ` ${p.refusal}` : ''}`;
};

// Of the view-label `problems`, the ones that may stop the build: those on a view it would CREATE. `reconcileView`
// never reapplies an existing view's filters, so the label in the spec of a view that is already there changes
// nothing the build writes (verify still reports it) - that is said once, not raised. The existence lookup is
// made only once a problem is found, so a build with nothing wrong pays no extra read; when the lookup cannot
// tell (a table the build has not created yet has no views to find), the view counts as one to create - the
// fail-closed answer.
async function blockingViewLabelProblems(problems, { provision, say }) {
  const existing = new Map();
  const viewExists = (name, entity) => {
    const key = `${entity}|${name}`;
    if (!existing.has(key)) existing.set(key, Promise.resolve().then(() => familiesOf(provision).discovery.findArtifact('view', { name, entity })).then((id) => !!id, () => false));
    return existing.get(key);
  };
  const blocking = [];
  for (const p of problems) {
    if (await viewExists(p.view, p.entity)) say(existingViewLabelNote(p));
    else blocking.push(p);
  }
  return blocking;
}

// `beforeAnyWrite`: the pre-flight stops the build before this run has written anything; the views phase, only
// before it writes a view. The pre-flight is tagged with the phase name the CLI's own pre-flight halts already
// carry (`preflight`): it is not part of the views phase, which has not started.
function viewLabelHalt(blocking, { beforeAnyWrite }) {
  // A label the environment shows to be wrong (`unknown`, `ambiguous`) is wrong on a re-run too, so such a halt is never
  // run again. One that only unanswered option reads left undecided (`unreadable`, each `why` reading e.g. "HTTP 503: ...")
  // may be answered next time, but only when every one of those reads was throttled or unavailable (429, 502, 503, 504): it then
  // carries that status, which the CLI's retry check (isTransientHalt) reads. Every other halt is never run again,
  // because the message quotes the user's own filter labels, and a label such as "SQL Timeout" must not read as transient.
  // The status is read from the START of a `why` - both of its forms open with it (`HTTP 503: ...` for an answer the read reported by value,
  // `HTTP 503 from <url>: ...` for the SDK's error) - and nowhere else: a `why` that quotes a column or a label in its words must not
  // pass for an answer of the service.
  const statusOf = (p) => { const m = /^\s*HTTP (\d{3})\b/.exec(String(p.why || '')); return m ? Number(m[1]) : null; };
  const throttled = blocking.length > 0 && blocking.every((p) => p.reason === 'unreadable' && isTransientStatus(statusOf(p)));
  return new BuildHalt(
    `${blocking.length} view filter value${blocking.length === 1 ? '' : 's'} cannot be resolved to an option of the table. ${beforeAnyWrite ? 'The build stopped before writing anything' : 'No view was written'}:\n${describeProblems(blocking)}`,
    { phase: beforeAnyWrite ? 'preflight' : 'views', code: 'view-filter-label-unresolved', recoverable: false, ...(throttled ? { retry: RETRY.SERVICE, statusCode: statusOf(blocking[0]) } : { retry: RETRY.NEVER }) });
}

// The build's pre-flight (ADO 6691114): before the first write of an apply that writes the data model, stop on a
// view-filter label the environment already shows to be wrong (engine/features/tables/filter-labels.js
// `checkViewFilterLabelsBeforeBuild`). Without it the first sign was Dataverse rejecting the saved view - after
// the tables and columns had been written, which left a half-built app for a typo in a filter.
//
// Only a DEFINITE answer halts here: a label that depends on something the build is about to create is left
// to the views phase, which asks again once the data model exists. So is a label the spec's own number stands in
// for (a maker renamed the option - view-filter-labels.js `specNumberStands`): no problem, and not handed on as
// final, because the views phase resolves it and WARNS about it, once. Returns what the environment already held
// and resolved - final, so the views phase takes it as it is (see checkViewFilterLabelsBeforeBuild) - or
// undefined when nothing was checked.
//
// NOT run at all when the spec carries a localized label (AB#6686428). The pre-flight's reads carry labels
// (every option's, in every language), and the measured hazard - documented on relationshipExists - is that
// a label-bearing metadata read ahead of a create makes Dataverse keep only the base-language label of a
// multi-language one, silently. Those reads were never measured to be safe, and a typo in a filter does not
// justify risking the labels the whole localization feature exists to keep, so a build that may create any
// localized label (any map on a table, column, option, lookup... - which of them the environment lacks is
// not knowable without reads) leaves the check to the views phase. That phase runs after every create, so
// it is still before any view is written; what is lost is only the guarantee that NOTHING was written yet.
// The dry run is unaffected: it creates nothing, so no create follows its reads.
async function preflightViewLabels(spec, provision, say) {
  const labelViews = viewsForLabels(spec).filter((v) => hasLabelUses(spec, v));
  if (!labelViews.length) return undefined;
  if (localizedLabelLcidsInSpec(spec).length) return undefined;
  const { problems, resolved } = await checkViewFilterLabelsBeforeBuild(spec, labelViews, viewLabelReaders(spec, provision));
  if (problems.length) {
    const blocking = await blockingViewLabelProblems(problems, { provision, say });
    if (blocking.length) throw viewLabelHalt(blocking, { beforeAnyWrite: true });
  }
  return resolved;
}

// The views phase's gate (ADO 6691114): the FINAL resolution of every option label a view filters on, against the
// ENVIRONMENT as the build left it (engine/features/tables/filter-labels.js), halting - before any view is written - on one
// that names nothing. The alternative is a filter whose value is the label's own text: Dataverse rejects it, or
// stores it and matches nothing, so a build that "succeeds" would ship it. A fresh reader, not the pre-flight's:
// the data model has been written since, and what the build created is what this reads. `prior` is what the
// pre-flight resolved from what already existed - a column, or the global choice a column the build creates is
// bound to - which the build leaves as it was. A localized spec has no `prior` (its pre-flight is skipped), so a
// column bound to a global choice whose own options cannot be read is resolved from the set itself.
//
// Returns what `viewDef` resolves values with, or null when no view names a label (nothing was read).
async function resolveViewLabelsOrHalt(spec, provision, say, prior) {
  const labelViews = viewsForLabels(spec).filter((v) => hasLabelUses(spec, v));
  if (!labelViews.length) return null;
  const { read, readGlobalChoice } = viewLabelReaders(spec, provision);
  const resolution = await resolveViewFilterLabels(spec, labelViews, { read, prior, readGlobalChoice });
  for (const w of resolution.warnings) say(w);
  if (!resolution.problems.length) return resolution;
  const blocking = await blockingViewLabelProblems(resolution.problems, { provision, say });
  if (!blocking.length) return resolution;
  throw viewLabelHalt(blocking, { beforeAnyWrite: false });
}

// #5: resolve a sub-grid's display TITLE. An explicit `sg.label` wins; otherwise a sub-grid is a LIST
// of children, so the child entity's plural display name reads best ("Tickets"), then its singular
// display name, then the child logical name as a last resort. Pure (no I/O) so the eval harness and
// the forms phase share ONE definition instead of drifting.
function subgridLabel(spec, sg) {
  if (sg.label) return sg.label;
  const child = entityByLogical(spec, String(sg.childEntity || '').toLowerCase());
  // Resolved through labelText: a LOCALIZED plural/display name is an object, and returning it here
  // put "[object Object]" into the form's section and control labels - and, because the form
  // projection stringifies for change detection, made two DIFFERENT localized labels hash the same.
  const lang = spec && spec.languageCode;
  return labelText(child && child.pluralName, lang) || labelText(child && child.displayName, lang) || sg.childEntity;
}

// The SDK's `enrichDefaultViews(table, columns)` saves each default view of `table` that the server lists
// (`savedqueries?$filter=returnedtypecode eq '<table>' and querytype eq 0`) by fetchArtifact -> updateElement('/columns') ->
// pushArtifact, and the save names the table from the workspace copy: the view adapter records
//   entityLogicalName: <the row's returnedtypecode> ?? <the fetchxml's <entity name>>
// and the update PATCH sends `returnedtypecode: <that>` back. Live-captured: a view of a table created moments before, read
// while the table is not yet in the metadata cache of the server that answers, comes back from RetrieveUnpublished as
//   { "savedqueryid": "<id>", "returnedtypecode": "none", "fetchxml": "<fetch ...><entity name=\"<table>\">...", ... }
// "none" is not null, so the copy records `entityLogicalName: "none"`, and a save of it is refused:
//   400 { "error": { "code": "0x80040203", "message": "Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml" } }
// Once the step had written its columns into such a copy it was dirty, and a plain fetchArtifact KEEPS a dirty copy while the
// server's etag has not moved (the SDK's applyFetchedArtifactUnlocked; the etag does not move, because nothing was saved): every
// later attempt and every later run read the view again, got the right table back, and still sent the copy that names none.
//
// The SDK keeps that rule itself (its enrichDefaultViews checks each default view's copy before and after its fetch): a copy
// that names another table and holds no other local change is fetched with overwrite; one with any other local change is
// kept byte for byte and the call stops with DEFAULT_VIEW_COPY_UNSENT_EDITS; and a fetch that still names another table
// stops with DEFAULT_VIEW_TABLE_UNRESOLVED, nothing edited or sent, the copy left clean so the next call's fetch replaces it.
// This turns those two stops into the build's own: the unresolved table into DEFAULT_VIEW_NO_TABLE_CODE (retry-policy.js,
// unsentDefaultView) - for a table this invocation created that is the lag the build runs again for, within the CLI's
// retries; for any other table it is final - and the kept copy into the `workspace-copy-unsent-edits` refusal. Any other
// error is answered as it is. A copy that names this table - every copy of a healthy build - is never stopped, so a
// healthy build sends exactly what it sent before.
function defaultViewStop(err, table) {
  const want = String(table).toLowerCase();
  const code = err && typeof err === 'object' ? err.code : undefined;
  if (code !== 'DEFAULT_VIEW_TABLE_UNRESOLVED' && code !== 'DEFAULT_VIEW_COPY_UNSENT_EDITS') return err;
  // The SDK's stop names the view and what its copy names only in its sentence, e.g.
  //   enrichDefaultViews: the server answered the default view <id> of 'new_ticket' with returnedtypecode 'none', so it ...
  //   enrichDefaultViews: the server answered the default view <id> of 'new_ticket' with no table, so it ...
  //   enrichDefaultViews: the local copy of the default view <id> of 'new_ticket' names 'none' and holds a change ...
  // so the view id and the table the copy names are read from it to say which view stopped; a sentence that does not
  // match still stops the same way, only without naming the view. Nothing is decided on what is read here.
  const text = typeof err.message === 'string' ? err.message : '';
  const id = (/\bdefault view ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(text) || [])[1];
  const namedQuoted = (/(?:returnedtypecode|names) '([^']*)'/.exec(text) || [])[1];
  const view = id ? `the default view ${id} of ${want}` : `a default view of ${want}`;
  if (code === 'DEFAULT_VIEW_TABLE_UNRESOLVED') {
    const named = namedQuoted ? `"${namedQuoted}"` : 'no table';
    return withCause(unsentDefaultView(`the server answered ${view} with returnedtypecode ${named}, so it was not edited and nothing was sent: a save of it would carry returnedTypeCode 0, which Dataverse refuses (0x80040203). The next attempt or run reads the view again`, want), err);
  }
  return refusal(`the local copy of ${view} in the workspace names no table of its own and holds a change that was never sent (an earlier run's or one made by hand \u2014 nothing can tell whose), so it was not replaced and nothing was written; the local copy was kept as it is. A copy that names no table can never be saved, so the change cannot reach the server from it. To keep the change, make it in the spec (the table's default-view columns) or on the server \u2014 a layout kept on the server survives the next build only with that table's enrichDefaultViews: false, since the build otherwise writes its own columns; to discard it, refresh the local copy: ${RESET_WORKSPACE}`, { code: 'workspace-copy-unsent-edits', cause: err });
}

// The identity query that finds an already-built artifact so a re-run or a retry-after-partial-failure
// REUSES it instead of creating a duplicate. These artifact types (savedquery/savedqueryvisualization/
// systemform) are otherwise always-create - the root of the "16 copies of everything" duplication. Forms
// additionally scope by TYPE (see FORM_TYPE_CODE - a name is unique only per (entity, type)). Returns null
// for types without a stable identity query.
function artifactIdentityQuery(type, def) {
  switch (type) {
    case 'view': return { set: 'savedquery', idField: 'savedqueryid', filter: `returnedtypecode eq '${odataLit(def.entityLogicalName)}' and name eq '${odataLit(def.name)}'` };
    case 'chart': return { set: 'savedqueryvisualization', idField: 'savedqueryvisualizationid', filter: `primaryentitytypecode eq '${odataLit(def.entityLogicalName)}' and name eq '${odataLit(def.name)}'` };
    case 'form': {
      // Scope by type when the formType is known so a Main-form identity never collides with a same-named
      // Quick View / Card. An unknown/absent formType falls back to name-only (back-compat).
      const t = FORM_TYPE_CODE[def.formType];
      return { set: 'systemform', idField: 'formid', filter: `objecttypecode eq '${odataLit(def.entityLogicalName)}' and name eq '${odataLit(def.name)}'${t != null ? ` and type eq ${t}` : ''}` };
    }
    // The app is keyed by its (deterministic) unique name. Reusing it on a re-run avoids a duplicate
    // appmodule (Dataverse 400s on a duplicate uniquename). NOTE: reuse does not re-push the sitemap,
    // so a genuine app EDIT must go through the download->hydrate->update flow, not a bare re-run.
    case 'app': return { set: 'appmodule', idField: 'appmoduleid', filter: `uniquename eq '${odataLit(def.uniqueName)}'` };
    default: return null;
  }
}

function chartDef(spec, ch) {  const entityLogical = ch.entity.toLowerCase();
  return { name: ch.name, description: String(ch.description || '').trim(), entityLogicalName: entityLogical, chartType: ch.chartType, isDefault: false,
    series: [{ attribute: `${entityLogical}id`, aggregate: ch.measure || 'count' }],
    categories: [{ attribute: String(ch.groupBy).toLowerCase() }], presentation: { showLegend: true, title: ch.name } };
}

module.exports = { artifactIdentityQuery, chartDef, appliedForm, appliedFormDescription, defaultViewStop, existingViewLabelNote, formDescriptionChange, plainText, textStands, preflightViewLabels, resolveViewLabelsOrHalt, subgridLabel, subgridViewId, viewLabelReaders, viewReconcileEdits };
