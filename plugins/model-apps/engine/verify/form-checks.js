'use strict';
// Forms: the published form reads, each form resolved to its deployed row, the default form and the form order.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { resolveExistingFormId } = require('../features/forms/form-lookup.js');
const { isDeclaredFormOn, isMainForm, plannedMainFormSequence, displayConditionsOrder, compareServedOrder } = require('../contract/form-order.js');
const { once } = require('./check-plan.js');
const { boundFormAbsent } = require('./binding-identity.js');

/**
 * Forms: the published form reads, each form resolved to its deployed row, the default form and the form order.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerForms(ctx) {
  const { spec, read, plan, selectedDefaultForms, orderSpec, declaredMainFormsByEntity, formIdentity, readBoundFormId } = ctx;
  // One published systemform row feeds the default flag, the layout proof and the stored order.
  // formRow selects all of them. Memoized for THIS verify only: the reader is reused, and a later
  // verify must observe a row that changed in between (a recorded FormXML can be rewritten).
  const publishedFormP = new Map();
  const ofAnotherForm = new Set(); // the ids a read answered with another form's row
  const useCombinedFormRead = typeof read.formRow === 'function';
  const publishedForm = (entity, formId) => {
    const key = String(formId || '').toLowerCase();
    if (!publishedFormP.has(key)) {
      publishedFormP.set(key, Promise.resolve().then(() => {
        const answer = read.formRow(entity, formId);
        Promise.resolve(answer).then((row) => { if (row && row.ofAnother) ofAnotherForm.add(key); }, () => {});
        return answer;
      }));
    }
    return publishedFormP.get(key);
  };
  const readDefaultState = async (entity, formId) => {
    if (useCombinedFormRead) {
      const row = await publishedForm(entity, formId);
      return row ? { isDefault: row.isDefault === true } : null;
    }
    return read.formDefaultState(entity, formId);
  };
  const readFormXml = async (entity, formId) => {
    if (useCombinedFormRead) {
      const row = await publishedForm(entity, formId);
      return (row && row.formxml) || null;
    }
    return read.formTopology(entity, formId);
  };
  const canReadDefault = useCombinedFormRead || typeof read.formDefaultState === 'function';
  const resolvedMainFormsByIndex = [];
  const formIds = []; // by the form's index in the spec: the row it is, once `formsResolved`
  const formsResolved = plan.each(spec.forms || [], async ({ add, unverified }, forms, formIndex) => {
  for (const f of forms) {
    const name = f.name || `${f.entity} form`;
    // A declared form is identified by its managed binding first (formIdentity): an unsettled one is unverified and read not at all,
    // a contradicting pin fails, and a bound one is read by its id alone. A declared form is never a default or ordered form
    // (formOrderSpecOf), so nothing below this concerns it.
    const who = formIdentity(f);
    if (who && who.open) { unverified.push(`form:${name} (${who.open})`); continue; }
    if (who && who.conflict) { add('form', name, false, who.conflict); continue; }
    if (who) {
      let bound = null;
      let detail = '';
      try { bound = await readBoundFormId(f, who); } catch (e) { detail = e.message; }
      formIds[formIndex] = bound;
      add('form', name, !!bound, bound ? '' : detail || boundFormAbsent(who));
      continue;
    }
    // Resolve with the SAME identity the build reconcile uses - (entity, name, TYPE) or a validated pinned
    // formId (which checks the row's table/type/name) - so verify can't be fooled by a same-named sibling
    // of another type, a mismatched pin, or a residual (entity,type,name) collision. resolveExistingFormId
    // THROWS on a collision / bad pin -> treat as NOT cleanly present (present:false surfaces the problem);
    // a not-yet-created table (MetadataCache 400) resolves to null -> correctly reported missing.
    let id = null;
    try {
      id = await resolveExistingFormId(read, { entityLogicalName: String(f.entity).toLowerCase(), name, formType: f.formType, formId: f.formId });
    } catch { id = null; }
    formIds[formIndex] = id;
    add('form', name, id);
    const entityLogical = String(f.entity || '').toLowerCase();
    if (id && (declaredMainFormsByEntity.get(entityLogical) || []).includes(f)) {
      resolvedMainFormsByIndex[formIndex] = { entityLogical, form: f, name, id };
    }
    if (id && selectedDefaultForms.get(entityLogical) === f && canReadDefault) {
      let state = null;
      let readError = null;
      try { state = await readDefaultState(entityLogical, id); } catch (e) { readError = (e && e.message) || String(e); }
      // Default-form promotion is a stored systemform flag, not a property of the App Spec or the
      // build result. A form can exist with the right name/type while still not being the table's
      // default, so this proves the platform row the model-driven runtime uses.
      // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
      const present = !!(state && state.isDefault === true);
      add('form-default', `${entityLogical}.${name}`, present, present ? '' :
        readError
          ? `could not read deployed systemform.isdefault: ${readError}`
          : `expected this Main form to be the table default, but deployed systemform.isdefault is ${state && state.isDefault === false ? 'false' : 'unreadable'}`);
    }
  }
  });
  // The forms that resolved as a declared Main form, per table, in the order the spec lists them - the
  // order the checks below report in - however the resolutions finished. They wait for every form's
  // resolution (`formsResolved`); tasks start in order, so those have all started by the time they ask.
  const resolvedMainForms = once(async () => {
    await formsResolved;
    const byEntity = new Map();
    for (const r of resolvedMainFormsByIndex) {
      if (!r) continue;
      if (!byEntity.has(r.entityLogical)) byEntity.set(r.entityLogical, []);
      byEntity.get(r.entityLogical).push({ form: r.form, name: r.name, id: r.id });
    }
    return byEntity;
  });
  if (canReadDefault) {
    plan.each([...selectedDefaultForms], async ({ add }, defaults) => {
    for (const [entityLogical, selected] of defaults) {
      const resolvedMainFormsByEntity = await resolvedMainForms();
      const selectedName = selected.name || `${selected.entity} form`;
      for (const sibling of resolvedMainFormsByEntity.get(entityLogical) || []) {
        if (sibling.form === selected) continue;
        let state = null;
        let readError = null;
        try { state = await readDefaultState(entityLogical, sibling.id); } catch (e) { readError = (e && e.message) || String(e); }
        const present = !!(state && state.isDefault !== true && !readError);
        add('form-default-unique', `${entityLogical}.${sibling.name}`, present, present ? '' :
          readError
            ? `could not read deployed systemform.isdefault: ${readError}`
            : state && state.isDefault === true
              ? `another spec-declared Main form is also default; expected only '${selectedName}' to be default`
              : 'could not prove this spec-declared Main form is not also default');
      }
    }
    });
  }

  // AB#6736948 - the Main Form Set order, for every table the build orders (engine/contract/form-order.js). Two
  // checks, because they answer different questions:
  //   form-order         what is STORED: each form's published <DisplayConditions Order>, which must
  //                      rise along the build's order. Independent of who runs verify.
  //   form-order-served  what the platform SERVES: the public RetrieveFilteredForms answer for the user
  //                      running verify. It sees what the stored check cannot - a form this spec does
  //                      not declare whose order puts it first - but only through that user's security
  //                      roles, so a form they may not open cannot be placed from their answer: that is
  //                      reported as unverified, never as a pass.
  // Neither sees a user's remembered form (the one they last switched to), which opens first for them
  // while they may open it; it is per user and not configuration (references/app-spec-schema.md).
  // A first form this user is not served is either one they may not open, or one that was published a moment ago and that the
  // platform does not serve yet (live: the same verify a moment later had one check more). The answer cannot tell the two
  // apart, so such a table waits in `notServed` and is asked about once more when every other check has run (checkServedAgain).
  const notServed = [];
  const checkServed = (add, entityLogical, planned, served, cmp) => {
    const first = planned[0].name;
    if (cmp.reason === 'order') {
      add('form-order-served', `${entityLogical} opens with '${first}'`, false, `'${cmp.before}' is served before '${cmp.after}' \u2014 build the spec again with --publish`);
    } else if (cmp.reason === 'ahead') {
      const ahead = (served || []).find((s) => String(s.id).replace(/[{}]/g, '').toLowerCase() === cmp.aheadId);
      const aheadName = (ahead && ahead.name) || cmp.aheadId;
      // The form served first can be one of this spec's declared forms (forms[].reconcile "declared"): formOrderSpecOf
      // leaves it out of the order the build sets, and validation refuses it in entities[].mainFormOrder, so the spec
      // remedy would fail. It is matched by its pinned formId or its name (a nameless form is "<entity> form", as
      // verify names it); a served row with no name and no pinned id cannot be matched, so it gets the neutral wording.
      const aheadNameLc = ahead && ahead.name ? String(ahead.name).toLowerCase() : null;
      const aheadDeclared = (spec.forms || []).some((f) => isDeclaredFormOn(f) && isMainForm(f)
        && String(f.entity || '').toLowerCase() === entityLogical
        && ((f.formId && String(f.formId).replace(/[{}]/g, '').toLowerCase() === cmp.aheadId)
          || (aheadNameLc !== null && String(f.name || `${f.entity} form`).toLowerCase() === aheadNameLc)));
      const what = aheadDeclared
        ? 'a declared form (forms[].reconcile "declared"), which is outside the form order the build sets'
        : aheadNameLc !== null ? 'a Main form this spec does not declare' : 'a Main form outside the form order the build sets';
      const remedy = aheadDeclared
        ? 'Move it down in Maker (Form settings > Form order)'
        : aheadNameLc !== null
          ? 'Move it down in Maker (Form settings > Form order), or declare it in forms[] and list it in entities[].mainFormOrder'
          : 'Move it down in Maker (Form settings > Form order)';
      add('form-order-served', `${entityLogical} opens with '${first}'`, false,
        `users without a remembered form open '${aheadName}' first: ${what}, whose form order is not after '${first}'. ${remedy}`);
    } else {
      add('form-order-served', `${entityLogical} opens with '${first}'`, true);
    }
  };
  // The second and last look, after every other read of the pass. What it cannot check is named as `unverified`, never left out in
  // silence; and a read that fails here fails nothing, since the first one was answered.
  const checkServedAgain = async ({ add, unverified }) => {
    for (const { entityLogical, planned } of notServed.splice(0)) {
      const left = (why) => unverified.push(`form-order-served:${entityLogical} (whether it opens with '${planned[0].name}' was not checked: ${why})`);
      let served = null;
      try { served = await read.servedMainForms(entityLogical); } catch (e) {
        left(`Dataverse did not serve that form to the user running verify, and could not be asked again: ${(e && e.message) || e}. Run verify again`);
        continue;
      }
      const cmp = compareServedOrder(planned, (served || []).map((s) => s.id));
      if (cmp.ok === null) left("Dataverse does not serve that form to the user running verify. If the form was published a moment ago, run verify again; if this stays, that user may not open the form, so verify as a user with its security roles");
      else checkServed(add, entityLogical, planned, served, cmp);
    }
  };
  if (useCombinedFormRead || typeof read.formTopology === 'function') {
    plan.each([...declaredMainFormsByEntity], async ({ add }, declaredMain) => {
    for (const [entityLogical, declared] of declaredMain) {
      if (!plannedMainFormSequence(orderSpec, entityLogical)) continue;
      const resolvedMainFormsByEntity = await resolvedMainForms();
      const resolved = resolvedMainFormsByEntity.get(entityLogical) || [];
      const idOf = new Map(resolved.map((r) => [r.form, r.id]));
      const nameOf = new Map(resolved.map((r) => [r.form, r.name]));
      // A form that did not resolve is already reported missing by its own check; its place cannot be.
      if (declared.some((f) => !idOf.get(f))) continue;
      const current = new Map();
      let readError = null;
      for (const f of declared) {
        try {
          current.set(f, displayConditionsOrder(await readFormXml(entityLogical, idOf.get(f))).order);
        } catch (e) {
          readError = `'${nameOf.get(f)}': ${(e && e.message) || e}`;
          break;
        }
      }
      const sequence = plannedMainFormSequence(orderSpec, entityLogical, current);
      const label = `${entityLogical}: ${sequence.map((f) => nameOf.get(f)).join(' > ')}`;
      if (readError) {
        add('form-order', label, false, `could not read the deployed form order (${readError})`);
        continue;
      }
      let problem = '';
      for (let i = 0; i < sequence.length && !problem; i += 1) {
        const o = current.get(sequence[i]);
        const prev = i > 0 ? current.get(sequence[i - 1]) : undefined;
        if (!Number.isFinite(o)) problem = `'${nameOf.get(sequence[i])}' has no form order in its published formxml`;
        else if (i > 0 && !(o > prev)) problem = `'${nameOf.get(sequence[i])}' (order ${o}) is not after '${nameOf.get(sequence[i - 1])}' (order ${prev})`;
      }
      add('form-order', label, !problem, problem ? `${problem} \u2014 build the spec again with --publish to put them in this order` : '');
      if (problem || typeof read.servedMainForms !== 'function') continue;

      let served = null;
      try { served = await read.servedMainForms(entityLogical); } catch (e) {
        add('form-order-served', entityLogical, false, `could not read the order the platform serves (RetrieveFilteredForms): ${(e && e.message) || e}`);
        continue;
      }
      const planned = sequence.map((f) => ({ name: nameOf.get(f), id: idOf.get(f) }));
      const cmp = compareServedOrder(planned, (served || []).map((s) => s.id));
      if (cmp.ok === null) notServed.push({ entityLogical, planned });
      else checkServed(add, entityLogical, planned, served, cmp);
    }
    });
  }
  // The id of the quick view form `quickViews[]` names, as the pass resolved it, or null: at once where that form is resolved, else a promise of it.
  const quickViewFormId = (qv) => {
    const lower = (value) => String(value || '').toLowerCase();
    const index = (spec.forms || []).findIndex((f) => f && f.name === qv.form && lower(f.entity) === lower(qv.targetEntity) && (f.formType || 'Main') === 'QuickView');
    const idOf = () => (formIds[index] ? lower(formIds[index]).replace(/[{}]/g, '') : null);
    return index < 0 || index in formIds ? idOf() : formsResolved.then(idOf);
  };
  return { useCombinedFormRead, readFormXml, quickViewFormId, ofAnotherForm, checkServedAgain };
}

module.exports = { registerForms };
