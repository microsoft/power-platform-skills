'use strict';
// Form layout and labels: the authoring language, the solution's translations, and each form's tabs, sections, fields and captions.
// A family of the verify pass (verify-spec.js): its register functions add the checks to the pass's plan, in the order the
// report lists them, and answer what later families read.

const { matchContainer, isEngineOwnedSection, isEngineHostSection, claimedByAuthoredName } = require('../contract/form-container-match.js');
const { authoredSectionNames, authoredTabNames, generatedTabName, generatedSectionName, formColumnsOf } = require('../contract/app-spec.js');
const { resolveExistingFormId } = require('../features/forms/form-lookup.js');
const { resolveLanguageCode } = require('../features/tables/language-code.js');
const { settleCaption } = require('./translation-labels.js');
const { sectionGridWidth, mergeFieldOptions, fieldOptionsMap, normalizeFieldEntry, compileFormIntent, isNonFieldControl } = require('../features/forms/artifact-intent.js');
const { rowOccupancy } = require('../contract/form-occupancy.js');
const { wantsTimeline, timelineVerifyProblem } = require('../contract/form-timeline.js');
const { isDeclaredFormOn } = require('../contract/form-order.js');
const { once } = require('./check-plan.js');
const { autoLayoutFieldFlags, notesHostInspector, formIdentityProblems, layoutAutoMatch, declaredLabels, authorsStringLabel, parseFormTopology } = require('./form-topology.js');
const { resolveSubgridView, subgridPlacementChecks } = require('./subgrid-checks.js');

/**
 * Form layout and labels: the authoring language, the solution's translations, and each form's tabs, sections, fields and captions.
 * @param {object} ctx - the pass (see verify-spec.js): spec, read, opts, ports, plan and what earlier families answered
 */
function registerFormLabels(ctx) {
  const { spec, read, opts, plan, formIdentity, readBoundFormId, useCombinedFormRead, readFormXml, quickViewFormId, publishedRows, viewIdentity, seen } = ctx;

  // Form TOPOLOGY. Existence is not proof of shape: every wrong-layout defect this plugin has hit -
  // fields flattened into the first section, a duplicate tab appended on each rebuild, a relocated
  // field piled into an already-full row - deployed a form that EXISTS with the right name and type,
  // so verify reported an unqualified PASS while the layout was wrong.
  //
  // Scope is deliberately the AUTHORED subset, not an exact match: the engine appends sub-grid and
  // notes sections the spec never declares, and a maker may add their own. So this asserts that every
  // tab and section the author declared is present, and that every field lands in the section the
  // author put it in - and says nothing about containers it did not declare.
  //
  // Only EXPLICIT layouts are checked. An `auto` layout declares no shape to honour, so there is
  // nothing to verify beyond the field list the existing checks already cover.
  //
  // Fail-closed: when the formxml cannot be read the check is reported NOT present with the read
  // error, never skipped - "we could not look" must not read as "the layout is correct". That
  // applies to a MISSING READER CAPABILITY too: gating the whole oracle on
  // `typeof read.formTopology === 'function'` let a reader without it skip every layout check, so an
  // explicit form passed verify on identity and default checks alone with no layout proof at all.
  const canReadTopology = useCombinedFormRead || typeof read.formTopology === 'function';
  // The language the build wrote a STRING tab or section label in, which a label is held to (labelProblem). It is the build's own resolution
  // (resolveLanguageCode), whose first answer is the language the build was HANDED: `opts.preResolvedLanguageCode`, what its SDK was made for
  // and so what every label was written in, else `opts.languageCode`, its `--language-code` flag (the standalone verify takes the same flag);
  // then the spec's `languageCode`, then the organization's base language. A build run with the flag in an organization whose base language
  // is another one publishes its captions in the flag's language, so a verify that held them to the organization's called them missing.
  //
  // Known or not: the build stops rather than pick a language when it cannot read the organization, and here a picked language would pass as
  // evidence about what an existing deployment was written in - a guess that passes a stale caption as readily as it fails a
  // correct one. So when nothing answers, the string labels are reported `unverified` with the reason (`undetermined`), not held to a language.
  // `fromOrganization` says the language was inferred, not given, so a mismatch can tell the maker a build run with another one needs the flag.
  // Read once per pass, and only when a form authors a string label.
  //
  // A language that is known is not always one the form's READ can show (labelProblem says why): a label compared in a language no label of the
  // form is in is listed `unverified` too, whichever way the language was learnt - unless the translation export of the app's solution (below) can settle it.
  let authoringLanguageP;
  const authoringLanguage = () => authoringLanguageP || (authoringLanguageP = (async () => {
    let fromOrganization = false;
    let reason;
    const lcid = await resolveLanguageCode({
      provision: read && typeof read.queryRecords === 'function' ? { queryRecords: (...args) => { fromOrganization = true; return read.queryRecords(...args); } } : undefined,
      spec,
      languageCode: opts.preResolvedLanguageCode || opts.languageCode,
      undetermined: (why) => { reason = why; return null; },
    });
    return lcid ? { lcid, fromOrganization } : { reason };
  })());
  // The translation export of the app's solution: the one read that carries a tab's and a section's caption in EVERY provisioned language, where the form's own read carries the
  // languages the platform chooses to show (labelProblem). It is a request that takes seconds (7.5-11.2 s measured, for a solution of one table, and more as the solution grows),
  // so it is made only when some caption needs it - the settling step of the form loop, below, is the one place that asks - and once for the whole pass: every form's task awaits the same
  // promise. `reason` is why there is no export; a reader that cannot ask for one (`translationLabels` is optional, like the other reads) is treated as no export at all, with no reason
  // to give, so the captions are listed exactly as they were before an export was read.
  const solutionName = spec.solution && spec.solution.uniqueName;
  const canReadTranslations = typeof read.translationLabels === 'function' && typeof solutionName === 'string' && solutionName !== '';
  const translations = once(async () => {
    let answer;
    try {
      answer = await read.translationLabels(solutionName);
    } catch (e) {
      return { ok: false, reason: (e && e.message) || String(e) };
    }
    if (!answer || typeof answer !== 'object') return { ok: false, reason: 'the reader gave no answer' };
    if (answer.ok === false) return { ok: false, reason: typeof answer.reason === 'string' && answer.reason !== '' ? answer.reason : 'no reason was given' };
    if (answer.ok !== true || !Array.isArray(answer.languages) || typeof answer.lookup !== 'function') return { ok: false, reason: 'the reader\'s answer is not an export' };
    return answer;
  });
  {
    plan.each(spec.forms || [], async ({ add, unverified, checks }, forms, formIndex) => {
    for (const f of forms) {
      const explicit = Array.isArray(f.tabs) && f.tabs.length > 0;
      const entity = String(f.entity || '').toLowerCase();
      const name = f.name || `${f.entity} form`;
      const formFieldOptions = fieldOptionsMap(f);
      // An AUTO layout declares no shape, so it has no topology to prove - but its `fieldOptions` can
      // still make a field read-only or hidden, which the build asserts on every apply. Those flags are
      // proven on their own (`form-field-state`); without this an auto-layout form's declared state was
      // never checked at all. Exactly the flags the BUILD writes are proven: those on the fields the
      // compiled layout places (autoLayoutFieldFlags). A flag on any other field is never applied, so
      // proving it failed a form the build had never been asked to change.
      const flagsAny = !explicit && Object.values(formFieldOptions).some((o) => o.readOnly === true || o.hidden === true);
      let autoFlagged = [];
      let autoCompileError = null;
      if (flagsAny) {
        try { autoFlagged = autoLayoutFieldFlags(spec, f); } catch (e) { autoCompileError = (e && e.message) || String(e); }
      }
      const kind = explicit ? 'form-topology' : autoFlagged.length || autoCompileError ? 'form-field-state' : 'form-identities';
      if (autoCompileError) {
        // Only an unvalidated spec reaches this (validation requires every table's primary column), but a
        // layout the compiler cannot read cannot say which fields the build places - so nothing is proven.
        add(kind, `${entity}.${name}`, false,
          `could not compile the layout to tell which fields the build places (${autoCompileError}) \u2014 the field state is unverified, not proven correct`);
        continue;
      }
      // A declared form's layout is read from the row its binding identifies (formIdentity), as its presence is: one that is unsettled
      // is unverified before anything is read, and a contradicting pin has already failed the form, so no other row's layout is held up.
      const who = formIdentity(f);
      if (who && who.open) { unverified.push(`${kind}:${entity}.${name} (${who.open})`); continue; }
      if (who && who.conflict) continue;
      if (!canReadTopology) {
        add(kind, `${entity}.${name}`, false,
          'this reader exposes no deployed-layout source, so the layout is UNVERIFIED \u2014 not proven correct');
        continue;
      }
      let id = null;
      let idError = null;
      try {
        id = who
          ? await readBoundFormId(f, who)
          : await resolveExistingFormId(read, { entityLogicalName: entity, name, formType: f.formType, formId: f.formId });
      } catch (e) { idError = (e && e.message) || String(e); }
      if (!id) {
        // A form that genuinely does not exist was already reported by the existence check above, so
        // saying it twice adds nothing. A FAILED resolution is different: the form may well be there
        // and correct, and silently skipping the layout check let a transient read failure pass as a
        // verified layout.
        if (idError) {
          add(kind, `${entity}.${name}`, false,
            `could not resolve the deployed form id (${idError}) \u2014 the layout is unverified, not proven correct`);
        }
        continue;
      }

      let xml = null;
      let readError = null;
      try { xml = await readFormXml(entity, id); } catch (e) { readError = (e && e.message) || String(e); }
      if (!xml) {
        add(kind, `${entity}.${name}`, false,
          `could not read the deployed form layout${readError ? `: ${readError}` : ''} \u2014 the layout is unverified, not proven correct`);
        continue;
      }

      // A duplicated cell/control ID can bind two otherwise valid rows to one UI identity. Check
      // the whole form, including header/footer and unbound controls, even for an unshaped auto form.
      const identityProblems = formIdentityProblems(xml);
      add('form-identities', `${entity}.${name}`, identityProblems.length === 0, identityProblems.join('; '));
      const { tabs: deployed, outer, languages: carriedLanguages } = parseFormTopology(xml);
      const row = publishedRows.get(String(id).toLowerCase()) || {};
      if (!row.ofAnother) seen.forms.push({ entity, name, xml, form: f, active: row.active });
      // Its sub-grids, quick views and handlers, and the fields of an automatic layout: nothing is said of a form that has them (form-content-checks.js).
      // A declared form has a check of its own (managed-form), over all of them.
      if (!who && !isDeclaredFormOn(f)) {
        const { checkFormContent } = require('./form-content-checks.js');
        let content = checkFormContent({
          spec, form: f, id, xml, ofAnother: row.ofAnother, tabs: deployed, layer: (...args) => (typeof read.formLayer === 'function' ? read.formLayer(...args) : { ok: false, why: 'this reader cannot read one layer' }), inline: opts.insideBuild === true, writes: opts.formWrites && opts.formWrites.of(formIndex),
          judged: new Set(autoFlagged.map(({ field }) => field)), quickViewId: quickViewFormId, again: opts.formReadWaits,
          viewOf: (sg) => resolveSubgridView(spec, sg, String(sg.childEntity).toLowerCase(), read, viewIdentity),
        });
        if (typeof content.then === 'function') content = await content;
        for (const detail of content.failed) add('form-content', `${entity}.${name}`, false, detail);
        for (const warning of content.warned) checks.push({ kind: 'form-content', name: `${entity}.${name}`, present: true, detail: '', warning });
        for (const why of content.unverified) unverified.push(`form-content:${entity}.${name} (${why})`);
      }
      // The Notes timeline, on any layout: Dynamics renders it only under the control id `notescontrol` in a
      // tall cell (engine/contract/form-timeline.js), so a form that carries it in the shape an older build wrote - or not at
      // all - has not got the timeline the spec asks for, however many other checks pass. The form need only
      // carry ONE timeline that renders: a maker may have moved it, or added their own, and the build never edits
      // a timeline it does not own. The engine's own host is judged by its rows as well (the build converges
      // them, so rows still missing are a fix not applied); a timeline a maker added, by its id and span alone.
      // What the detail tells the maker to do follows what a build will do about THIS form, which is not always
      // "build again" (timelineVerifyProblem) - and what it does to the fields in the host first is predicted from the
      // spec and this published form (notesHostInspector).
      if (wantsTimeline(spec, f)) {
        const problem = timelineVerifyProblem(deployed, isEngineHostSection, { inspect: notesHostInspector(spec, f, deployed) });
        add('form-timeline', `${entity}.${name}`, !problem, problem);
      }
      // Sub-grids that declare where they go (`tab` / `column` / `after` / `before`) are checked against the
      // deployed form on every layout; the others have no place to hold the form to. An explicit layout's tabs
      // and sections are matched the way the build matched them (further down, where the matches are made); an
      // auto layout's one tab and section are looked up by the names the compiler gives them.
      const placedGridChecks = (match) => {
        for (const c of subgridPlacementChecks(spec, f, deployed, match)) add('form-subgrid', `${entity}.${name}: ${c.name}`, c.ok, c.detail);
      };
      if (!explicit) {
        const autoTab = layoutAutoMatch(deployed);
        placedGridChecks(autoTab);
      }
      if (!explicit && !autoFlagged.length) continue;

      const problems = [];
      // A declared flag against the deployed attribute, where an absent attribute is what the form
      // renders without one: shown, expanded, labelled, editable. Reported in the spec's own terms
      // (`specClause`), which for `hidden` is the inverse of the attribute it sets.
      const flagProblem = (what, xmlAttr, deployedValue, wantAttr, renderedDefault, specClause) => {
        const got = deployedValue === undefined ? renderedDefault : deployedValue;
        if (got !== wantAttr) {
          problems.push(`${what} is deployed with ${xmlAttr}="${got}"${deployedValue === undefined ? ' (absent, the default)' : ''}, the spec declares ${specClause}`);
        }
      };
      const stateFlag = (what, specKey, xmlAttr, deployedValue, want) => flagProblem(what, xmlAttr, deployedValue, want, true, `${specKey}: ${want}`);
      // A container's published labels against the one the spec AUTHORS for it, language by language. A label is a (languagecode,
      // description) pair: the platform keeps one per language, and a maker's translations stay beside the one the build writes, so
      // a label is held to the pair the spec declares and never to the same text in any other language - "Summary" published only in
      // French is not the English relabel that never landed. A string is the build's authoring language (`language`); a localized
      // label, a map keyed by LCID, is one pair per entry, and only what it declares is held (a translation it does not mention is a
      // maker's). A declared label the published container carries in no such language - or carries no label at all - is a mismatch
      // like any other: nothing published is no proof of the caption, so it never certifies one. Not compared: a container the spec
      // gives no label (the compiler's `General` / `Details` default is what the build writes on create and fills in on a rebuild, but
      // the spec never asked for it, and a maker's own caption on such a container is not a relabel that failed to land).
      // `language` is the form's authoring language (authoringLanguage): a string label is held to it, and where it is not known there is nothing
      // to hold the string to - it is listed in `unverifiedLabels`, neither passed nor failed. A label map names its own languages and is compared
      // as ever. `comparedInOrganizationLanguage` is set when a string was held to a language inferred from the organization and the container
      // carries captions only in others, which is what a build run with a language flag leaves: the detail then says what to give verify.
      //
      // A language is also one the READ may not show, however well known: the platform decides which languages' labels go into the FormXML a caller
      // reads, and it can return fewer than the form stores. Measured live - a form built and published with Spanish (3082) captions in an
      // organization whose base language is English (1033) keeps both languages (a translation export finds them), yet the published FormXML
      // comes back with every label in 1033 alone, whether or not the request asks for the other language:
      //   <tab name="t"><labels><label description="Overview" languagecode="1033" /></labels> ...
      // The Spanish caption is then missing from the READ, not from the form, and failing it as missing failed a build that had written it right. So
      // when no label anywhere in the form - `carriedLanguages`, any element's - is in the language a label is compared in, that language is one this
      // read cannot show: the label is not compared but listed in `unshownLabels`, neither passed nor failed, like a language that cannot be
      // established. A map is split the same way, entry by entry: the languages the read carries are compared and the others listed. A language
      // that some label does carry is compared exactly as above, strictly - a stale caption in it fails. `carriedLanguages` is empty only for a form
      // that publishes no label at all, which names no language to be missing from: what such a form lacks is a caption, and is a mismatch as ever
      // (the read measured live carried every label of the form, in the base language).
      // RetrieveLocLabels cannot read them either (a form's `formxml` "does not support localized labels": HTTP 400). A translation export can - it carries every provisioned
      // language, the published layer, one row per tab or section keyed by the id the element has in the FormXML - so the captions a read cannot show are looked up there
      // (the settling step below, which asks for the export once per pass and only when there is such a caption), and only the ones the export cannot settle stay `unverified`.
      const unverifiedLabels = [];
      const unshownLabels = new Map();
      let comparedInOrganizationLanguage;
      const labelProblem = (what, container, authored, language) => {
        const known = language && language.lcid;
        if (typeof authored === 'string' && authored !== '' && !known) { unverifiedLabels.push(what); return; }
        const have = (container && container.labels) || [];
        for (const [lcid, text] of declaredLabels(authored, known)) {
          if (carriedLanguages.length && !carriedLanguages.includes(lcid)) {
            if (!unshownLabels.has(lcid)) unshownLabels.set(lcid, { items: [] });
            // Each caption is kept with the id of the deployed tab or section it was compared against and the text the spec declares: all a translation export needs to settle it.
            // A string label is compared in the language verify is told, so a read that carries others is something a maker can act on by telling it one of them;
            // a map names its languages itself, and there is nothing to tell.
            unshownLabels.get(lcid).items.push({ what, id: container && container.id, text, string: typeof authored === 'string' });
            continue;
          }
          if (have.some((l) => l.lcid === lcid && l.text === text)) continue;
          const declared = `the spec declares label: ${JSON.stringify(text)} in language ${lcid}`;
          const same = have.filter((l) => l.lcid === lcid);
          if (same.length) problems.push(`${what} is deployed with ${same.length === 1 ? 'label' : 'labels'} ${same.map((l) => JSON.stringify(l.text)).join(', ')} in language ${lcid}, ${declared}`);
          else if (have.length) {
            problems.push(`${what} is deployed with no label in language ${lcid} (it has ${have.map((l) => `${JSON.stringify(l.text)} in ${l.lcid === undefined ? 'no language' : l.lcid}`).join(', ')}), ${declared}`);
            if (typeof authored === 'string' && language.fromOrganization) comparedInOrganizationLanguage = known;
          } else problems.push(`${what} is deployed with no label, ${declared}`);
        }
      };
      // The state the build asserts for a field: only the ENABLED flags are ever written (a rebuild never
      // clears a lock or a hide applied in the designer), so only `true` is proven. `where` says where a SECOND (or
      // later) cell of the field sits - "section 'x'", "the form header" - which the message then names as another placement; the first
      // cell reads as it always did.
      const fieldStateProblems = (fl, eff, dc, where) => {
        const what = where === undefined ? `field '${fl}'` : `field '${fl}' (another placement, in ${where})`;
        if (eff.hidden === true) flagProblem(what, 'visible', dc.visible, false, true, 'hidden: true');
        if (eff.readOnly === true) flagProblem(what, 'disabled', (dc.control || {}).disabled, true, false, 'readOnly: true');
      };
      // EVERY cell of a bound field on the published form, each with where it sits: the body's sections in form order, then the form's
      // header and its footer, and each tab's own header and footer, which hold cells of their own (a maker can place a field there). The
      // build asserts a read-only or hidden field on all of them (a deployed form can hold a field more than once: a maker can place it in
      // a second section, or in the header), so verify holds all of them to it - a second placement left editable or visible is a mismatch,
      // like the first.
      const bodyCellsOf = (fl) => {
        const out = [];
        for (const t of deployed) for (const c of t.columns || []) for (const s of c.sections || []) for (const r of s.rows || []) for (const cell of r.cells || []) {
          if (cell.control && cell.control.fieldName === fl && !isNonFieldControl(cell.control)) out.push({ cell, where: `section '${String(s.name || '(unnamed)')}'` });
        }
        return out;
      };
      const cellsOf = (fl) => [...bodyCellsOf(fl), ...outer
        .filter(({ cell }) => cell.control && cell.control.fieldName === fl && !isNonFieldControl(cell.control))
        .map(({ part, tab, cell }) => ({ cell, where: part === 'header' || part === 'footer' ? `the form ${part}` : `the ${part.slice(3)} of tab '${String(tab || '(unnamed)')}'` }))];
      // The cells of `fl` other than `first` - the one already judged - held to the same flags.
      const otherPlacementProblems = (fl, eff, first) => {
        for (const { cell, where } of cellsOf(fl)) if (cell !== first) fieldStateProblems(fl, eff, cell, where);
      };
      if (!explicit) {
        // Every field here is one the build places on the form, so a flagged field the deployed form does not carry is a
        // mismatch: its state cannot be deployed without it. Skipping it passed a form whose read-only
        // field a maker had removed. The build asserts the flags on every cell of the field, so each cell is proven.
        for (const { field, readOnly, hidden } of autoFlagged) {
          // The first cell is the one the layout places, in the body: a field only the header holds is not on the form's layout.
          const dc = (bodyCellsOf(field)[0] || {}).cell;
          if (!dc) {
            const declared = [readOnly && 'readOnly: true', hidden && 'hidden: true'].filter(Boolean).join(' and ');
            problems.push(`field '${field}' is not on the deployed form, so its ${declared} is not deployed`);
            continue;
          }
          fieldStateProblems(field, { readOnly, hidden }, dc);
          otherPlacementProblems(field, { readOnly, hidden }, dc);
        }
        add(kind, `${entity}.${name}`, problems.length === 0,
          problems.length ? `deployed field state does not match the authored one \u2014 ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; +${problems.length - 6} more` : ''}` : '');
        continue;
      }
      // What the COMPILER emitted for this layout - tab state, form-column widths, section state - taken
      // from the compiler itself rather than re-derived, so verify expects exactly what the build was asked
      // to converge (an undeclared width is the equal split, an undeclared flag is `true`). Its tabs, their
      // form-columns and their sections line up index for index with the spec's; the compiler only APPENDS
      // (the notes section, after the first tab's authored sections). The build compiled this same layout,
      // so it compiles here too.
      // The language a string label of this layout is held to, when it authors one (labelProblem).
      const labelLanguage = authorsStringLabel(f) ? await authoringLanguage() : undefined;
      const compiledTabs = compileFormIntent(spec, f).tabs || [];
      // Where the DEPLOYED form actually placed each bound field, as the IDENTITY of the section
      // holding it - not merely its name.
      //
      // A name alone aliases: the builder can produce two sections called `packed_fields` in
      // DIFFERENT tabs (one holding the fields, one empty in the requested tab), and a name-keyed
      // comparison found the empty one equal to the real one and reported verify PASS while the
      // requested relocation had not happened. Live-reproduced: 28/28 PASS against a form whose
      // fields were in the wrong tab.
      //
      // The identity is the section object itself, so a later comparison can ask "is this the SAME
      // section I matched?" rather than "does it have the same name as the one I matched?".
      const placedIn = new Map();
      for (const t of deployed) for (const c of t.columns || []) for (const sec of c.sections || []) {
        for (const fl of sec.fields || []) if (!placedIn.has(fl)) placedIn.set(fl, sec);
      }

      // ORDER. The authored containers must deploy in the layout's order - the build moves them into it
      // (planOrderMoves). Only their RELATIVE order is compared: a tab or section the layout does not
      // mention (a maker's own, an engine host) has no place in it. `matched` holds the deployed index of
      // each container matched, in layout order.
      const orderProblem = (matched, what) => {
        if (matched.every((m, i) => i === 0 || matched[i - 1].index < m.index)) return;
        const deployedOrder = matched.slice().sort((a, b) => a.index - b.index).map((m) => m.name);
        problems.push(`${what} are deployed in the order ${deployedOrder.join(', ')}; the spec orders them ${matched.map((m) => m.name).join(', ')}`);
      };
      const sameWidth = (got, want) => {
        const pct = (w) => { const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(String(w === undefined ? '' : w)); return m ? Number(m[1]) : null; };
        return pct(got) !== null && pct(got) === pct(want);
      };
      // Match containers the way the BUILD does - name, then label, then position - using the same
      // function it uses. A label- or position-matched container deliberately KEEPS its deployed
      // name (form scripts and business rules reference section names), so looking one up by the
      // AUTHORED name reported a perfectly good auto-to-explicit migration as "section absent" and
      // failed a build that had done exactly what was asked. Live-reproduced.
      const claimedTabs = new Set();
      const tabOrder = [];
      // Where each authored tab / section was matched on the deployed form - what a sub-grid's placement is
      // judged against (subgridPlacementChecks), since a matched container keeps its deployed name.
      const matchedTabs = [];
      const matchedSections = new Map();
      // The section names the author declared - the same set the build's compiler records - so the
      // label and position passes skip a section another want owns by name, exactly as the build does.
      // Tabs follow the same rule, from the same kind of set.
      const authoredNames = authoredSectionNames(f);
      const tabSkip = claimedByAuthoredName(authoredTabNames(f));
      const otherPlacementsChecked = new Set();
      f.tabs.forEach((t, ti) => {
        if (!t || typeof t !== 'object') return;
        const tabName = String(t.name || generatedTabName(ti)).toLowerCase();
        // Match the label the COMPILER emits, not the raw authored one. `compileFormIntent` defaults
        // a tab to 'General' and a section to 'Details', so the deployed container carries the
        // default - comparing against `undefined` would skip the label pass and fall through to
        // position, picking a different container than the build did.
        const tabHit = matchContainer(deployed, { name: tabName, label: t.label || 'General' }, ti, { claimed: claimedTabs, skip: tabSkip });
        if (!tabHit) { problems.push(`tab '${tabName}' is absent`); return; }
        claimedTabs.add(tabHit.index);
        tabOrder.push({ name: tabName, index: tabHit.index });
        matchedTabs[ti] = tabHit.index;
        const got = tabHit.item;
        const compiledTab = compiledTabs[ti] || {};
        stateFlag(`tab '${tabName}'`, 'expanded', 'expanded', got.expanded, compiledTab.expanded !== false);
        stateFlag(`tab '${tabName}'`, 'visible', 'visible', got.visible, compiledTab.visible !== false);
        labelProblem(`tab '${tabName}'`, got, t.label, labelLanguage);
        const authoredColumns = formColumnsOf(t);
        if ((got.columns || []).length < authoredColumns.length) {
          problems.push(`tab '${tabName}' has ${(got.columns || []).length} form-column(s), the spec declares ${authoredColumns.length}`);
        }
        authoredColumns.forEach((col, ci) => {
          const sections = (col && Array.isArray(col.sections)) ? col.sections : [];
          const deployedColumn = (got.columns || [])[ci];
          const deployedSections = (deployedColumn || {}).sections || [];
          const compiledColumn = (compiledTab.columns || [])[ci] || {};
          // The width the build writes on every apply - the authored one, or the compiler's equal split.
          if (deployedColumn && compiledColumn.width !== undefined && !sameWidth(deployedColumn.width, compiledColumn.width)) {
            problems.push(`tab '${tabName}' form-column ${ci + 1} is deployed ${deployedColumn.width === undefined ? 'with no width' : `${deployedColumn.width} wide`}, the spec declares ${compiledColumn.width}`);
          }
          const claimedSections = new Set();
          const sectionOrder = [];
          sections.forEach((sec, si) => {
            if (!sec || typeof sec !== 'object') return;
            const secName = String(sec.name || generatedSectionName(ti, ci, si)).toLowerCase();
            // Every want here is authored (the spec's own sections), and an authored section never
            // matches an engine HOST by name, label or position - the same rule the build's topology pass
            // follows, a host a maker added a field to included. A section a maker filled with a control
            // but that carries the authored name is still found by it.
            const secHit = matchContainer(deployedSections, { name: secName, label: sec.label || 'Details' }, si,
              { claimed: claimedSections, skip: (s) => isEngineOwnedSection(s) || isEngineHostSection(s) || claimedByAuthoredName(authoredNames)(s), nameSkip: isEngineHostSection });
            if (!secHit) {
              problems.push(`section '${secName}' is absent from tab '${tabName}' form-column ${ci + 1}`);
              return;
            }
            claimedSections.add(secHit.index);
            sectionOrder.push({ name: secName, index: secHit.index });
            matchedSections.set(secName, { ti: tabHit.index, ci, si: secHit.index });
            const compiledSection = (compiledColumn.sections || [])[si] || {};
            stateFlag(`section '${secName}'`, 'visible', 'visible', secHit.item.visible, compiledSection.visible !== false);
            stateFlag(`section '${secName}'`, 'showLabel', 'showlabel', secHit.item.showLabel, compiledSection.showLabel !== false);
            labelProblem(`section '${secName}'`, secHit.item, sec.label, labelLanguage);
            // The grid width the COMPILER emits for this authored section - taken from the same
            // function the compiler uses, never re-derived here. Reading the raw `columns` instead
            // failed forms that deployed exactly as compiled: an omitted `columns` compiles to 1,
            // and a QuickCreate section is capped at 1, so "the spec declares 2" was never what the
            // build was asked to produce. It is still the AUTHORED width, not the deployed one - see
            // the span comparison below for why that distinction matters.
            const wantCols = sectionGridWidth(sec, f.formType || 'Main');
            // GRID WIDTH. Checked independently, because the span comparison below derives its
            // expectation from the AUTHORED width: without this, a section deployed narrower than
            // asked would go unreported AND would quietly lower the span expectation to match
            // itself.
            const secCols = Number(secHit.item.columns);
            if (Number.isFinite(secCols) && secCols !== wantCols) {
              problems.push(`section '${secName}' is deployed ${secCols} column(s) wide, the spec declares ${wantCols}`);
            }
            // OCCUPANCY: no deployed row may carry more columns of content than its section has.
            // This is the shape defect the reconcile fixes (a field packed into a full row, or a
            // widened span overflowing one), and a field-to-section check alone cannot see it.
            // Skipped when the deployed section declares no width - unknown is not "one".
            //
            // A row-spanning cell also fills its column(s) in the rows beneath it (FormXML rows follow
            // HTML-table semantics), so a row's occupancy is its own cells PLUS the slots still reserved
            // by spans from the rows above. Counting a row's own cells alone verified a full row
            // sitting under a rowspan - live, `[name rowspan=2, tier] / [code, zeta]` in a 2-column
            // section passed, with row 2 needing three columns.
            if (Number.isFinite(secCols) && secCols >= 1) {
              for (const [ri, occupancy] of rowOccupancy(secHit.item.rows || []).entries()) {
                if (occupancy.used > secCols) {
                  problems.push(`section '${secName}' row ${ri + 1} carries ${occupancy.used} columns of content`
                    + (occupancy.reserved ? ` (${occupancy.reserved} reserved by a row-spanning cell above)` : '')
                    + ` in a ${secCols}-column section`);
                }
              }
            }
            // A span the author DECLARED must be the deployed span. An UNDECLARED one is not
            // checked - the build never writes it, so a maker's hand-widened cell must survive
            // both the rebuild and the verification.
            //
            // "Declared" means what the COMPILER was asked for: the inline entry merged over the
            // form's `fieldOptions`, by the compiler's own merge. Checking inline objects only left
            // every `fieldOptions` span unverified - including one the build had to skip.
            const deployedCellOf = (logical) => (secHit.item.rows || [])
              .flatMap((r2) => r2.cells || [])
              .find((c) => c.control && c.control.fieldName === logical && !isNonFieldControl(c.control));
            for (const entry of (sec.fields || [])) {
              const inline = normalizeFieldEntry(entry);
              const fl = inline.name;
              if (!fl) continue;
              const eff = mergeFieldOptions(formFieldOptions[fl], inline, fl);
              const dc = deployedCellOf(fl);
              if (!dc) continue; // placement is reported separately below
              fieldStateProblems(fl, eff, dc);
              // ...and every other cell the form holds the field in, wherever it sits - once per field: a layout that lists one twice
              // (the spec gate refuses it) would otherwise report its other placements twice.
              if (!otherPlacementsChecked.has(fl)) {
                otherPlacementsChecked.add(fl);
                otherPlacementProblems(fl, eff, dc);
              }
              for (const key of ['colspan', 'rowspan']) {
                const declared = Number(eff[key]);
                if (!Number.isFinite(declared) || declared < 1) continue; // not declared
                // Compare the EFFECTIVE span, clamped against the AUTHORED grid width - never the
                // deployed one. Deriving the expectation from what was deployed let a section that
                // came out too narrow LOWER ITS OWN EXPECTATION and excuse a wrong span: authored
                // `columns: 4, colspan: 4` deployed as `columns: 1, colspan: 1` verified PASS. The
                // deployed width is now reported separately above, so both faults are visible.
                //
                // Only `colspan` is bounded by the grid; `rowspan` has no such limit, so it is
                // compared as authored.
                const want = key === 'colspan' ? Math.min(declared, wantCols) : declared;
                const got = Number(dc[key]) || 1;
                if (got !== want) {
                  problems.push(`field '${fl}' has ${key} ${got}, the spec declares ${declared}`
                    + (want !== declared ? ` (clamped to ${want} by the ${wantCols}-column section)` : ''));
                }
              }
            }
            // Fields are compared against the section OBJECT that was matched, not its name - the
            // deployed section legitimately keeps its own name, and two sections can share one.
            // Identity comparison is what catches a field sitting in a same-named section under a
            // DIFFERENT tab, which a name comparison reported as correct.
            for (const entry of (sec.fields || [])) {
              const fieldName = typeof entry === 'string' ? entry : (entry && entry.name);
              if (!fieldName) continue;
              const fl = String(fieldName).toLowerCase();
              const where = placedIn.get(fl);
              if (where === undefined) problems.push(`field '${fl}' is not placed on the deployed form`);
              else if (where !== secHit.item) {
                const whereName = String(where.name || '').toLowerCase();
                problems.push(`field '${fl}' is deployed in section '${whereName}'`
                  + (whereName === secName ? ' under a different tab' : '')
                  + `, the spec places it in '${secName}'`);
              }
            }
          });
          orderProblem(sectionOrder, `the sections of tab '${tabName}' form-column ${ci + 1}`);
        });
      });
      orderProblem(tabOrder, 'the tabs');

      // The captions the form's read cannot show (`unshownLabels`) are looked up in the translation export of the app's solution - by the id of the tab or section each was compared
      // against, in the language the spec declares it in - and judged like any other: the same text is right, and anything else is a mismatch (an empty cell is a caption that is not
      // there). What the export cannot say stays in `unshownLabels`, with the reason, to be listed `unverified` as it was before an export was read; `held.note` is what the entry
      // says of the export then - that it could not be read, or what it could not settle. A mismatch is a problem of THIS form, so this runs before its check is reported.
      if (unshownLabels.size && canReadTranslations) {
        const exported = await translations();
        for (const [lcid, held] of unshownLabels) {
          const whys = [];
          held.items = held.items.filter((item) => {
            if (!exported.ok) return true;
            const settled = settleCaption(exported, { entity, id: item.id, lcid, text: item.text, what: item.what });
            if (settled.state === 'same') return false;
            if (settled.state === 'unsettled') {
              if (!whys.includes(settled.why)) whys.push(settled.why);
              return true;
            }
            const declared = `the spec declares label: ${JSON.stringify(item.text)} in language ${lcid}`;
            const others = settled.others.map((other) => `${JSON.stringify(other.text)} in ${other.lcid}`).join(', ');
            const source = `the translation export of solution '${solutionName}'`;
            const absent = `the form read does not carry language ${lcid}`;
            problems.push(settled.have === ''
              ? `${item.what} is deployed with no label in language ${lcid} (${source} has none${others ? `, only ${others}` : ''}; ${absent}), ${declared}`
              : `${item.what} is deployed with label ${JSON.stringify(settled.have)} in language ${lcid} (${source} shows it; ${absent}), ${declared}`);
            // A string label held to the language the organization has is held to a guess when the build was run in another: the detail below says what to give verify.
            if (item.string && labelLanguage && labelLanguage.fromOrganization) comparedInOrganizationLanguage = lcid;
            return false;
          });
          if (held.items.length === 0) unshownLabels.delete(lcid);
          else held.note = exported.ok ? { whys } : { failed: exported.reason };
        }
      }

      add('form-topology', `${entity}.${name}`, problems.length === 0,
        problems.length ? `deployed layout does not match the authored one \u2014 ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; +${problems.length - 6} more` : ''}${
          comparedInOrganizationLanguage === undefined ? '' : ` \u2014 the labels were compared in the organization's base language (${comparedInOrganizationLanguage}), because verify was told no other: if the build was run with --language-code, give verify the same flag (or pin "languageCode" in the spec)`}` : '');
      if (unverifiedLabels.length) {
        const n = unverifiedLabels.length;
        unverified.push(`form-labels:${entity}.${name} (${n === 1 ? 'the label' : 'the labels'} of ${unverifiedLabels.slice(0, 6).join(', ')}${n > 6 ? `, +${n - 6} more` : ''} ${n === 1 ? 'was' : 'were'} not compared: `
          + `the language the build wrote ${n === 1 ? 'it' : 'them'} in could not be established (${labelLanguage.reason}). `
          + `Pass --language-code <lcid> (the one the build was run with) or set "languageCode" in the spec to compare ${n === 1 ? 'it' : 'them'})`);
      }
      // The labels compared in a language the form's read does not carry (labelProblem), one entry per language: what happened, and what to do. A string
      // label's language is the one verify was told, so the maker may also tell it another the read carries - and where it was not told but inferred from
      // the organization, the flag that gives it the build's own is what most likely settles it.
      for (const [lcid, held] of unshownLabels) {
        const whats = held.items.map((item) => item.what);
        const n = whats.length;
        const string = held.items.some((item) => item.string);
        const inferred = string && labelLanguage && labelLanguage.fromOrganization
          ? ` (verify used the organization's base language, because it was told no other: if the build was run with --language-code, give verify the same flag, or pin "languageCode" in the spec)`
          : '';
        // What the translation export, asked for these captions, could not do about them: be read at all, or settle them.
        const exportNote = !held.note ? '' : held.note.failed !== undefined
          ? `A translation export of solution '${solutionName}' could not be read (${held.note.failed}). `
          : `A translation export of solution '${solutionName}' was read, but it cannot settle ${n === 1 ? 'it' : 'them'}: ${held.note.whys.join('; ')}. `;
        unverified.push(`form-labels:${entity}.${name} (${n === 1 ? 'the label' : 'the labels'} of ${whats.slice(0, 6).join(', ')}${n > 6 ? `, +${n - 6} more` : ''} in language ${lcid} ${n === 1 ? 'was' : 'were'} not compared: `
          + `the environment's form read returns labels only in ${carriedLanguages.join(', ')}, so labels written in ${lcid} cannot be read back from it. `
          + exportNote
          + `Check ${n === 1 ? 'it' : 'them'} in Power Apps with that language${string ? `, or verify in a language the read carries${inferred}` : ''})`);
      }
      placedGridChecks({
        tab: (i) => matchedTabs[i],
        section: (secName) => matchedSections.get(secName),
      });
    }
    });
  }
}

module.exports = { registerFormLabels };
