'use strict';
// The decisions of the form page embeds step (generative pages placed on a Main form), as a table of cases run against ONE copy of the
// module: the spec gate, the plan over a form as read, the apply through the build's create port, the whole step with its report and halt,
// the pages-phase rule for a run's phases and the FormXML check of a deployed form. Every double here is a plain function with no require,
// so the same cases run against the copy Node loads and a copy loaded in a bare V8 context, and their transcripts compare as JSON.
// A build's page ids are handed as a plain object (`keyToId`), not a Map: the step reads a Map with `instanceof`, which a Map made in
// another realm does not pass — a host makes its own Map, so the plain-object reading is the one both realms share here.

const PAGE = '00000000-0000-4000-8000-00000000002a';
const OTHER_PAGE = '00000000-0000-4000-8000-00000000002b';
const FORM = '00000000-0000-4000-8000-000000000001';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function specWith({ genPages, placement, sitemap = true, formType, tabs, forms } = {}) {
  return {
    schemaVersion: 2,
    pages: [
      { key: 'case-summary', name: 'Case Summary', ...(placement ? { placement } : {}) },
      { key: 'case-notes', name: 'Case Notes' },
    ],
    appShell: { areas: [{ groups: [{ subAreas: [{ title: 'Notes', page: 'case-notes' }, ...(sitemap ? [{ title: 'Summary', page: 'case-summary' }] : [])] }] }] },
    forms: forms || [{ entity: 'new_ticket', name: 'Main', ...(formType ? { formType } : {}),
      tabs: tabs || [{ name: 'tab_general', sections: [{ name: 'section_general', fields: ['new_name', 'new_code'] }] }],
      ...(genPages ? { genPages } : {}) }],
  };
}
const EMBED = { key: 'summary', page: 'case-summary', tab: 'tab_general', section: 'section_general' };

const field = (name, n) => ({ cells: [{ id: `cell-${n}`, control: { id: `ctl-${n}`, fieldName: name } }] });
const pageCell = (n, pageId, inputData) => ({ cells: [{ id: `cell-${n}`, rowspan: 6, control: { id: `ctl-${n}`, genPage: { pageId, ...(inputData ? { inputData } : {}) } } }] });
function formArtifact(rows, { columns = 1, sections } = {}) {
  return { id: FORM, tabs: [{ name: 'tab_general', columns: (sections || [{ name: 'section_general', columns, rows }]).map((s) => ({ sections: [s] })) }] };
}

// A form backend double: every request in order, answered from the artifact it holds, with ids it mints for a cell or control given none.
function formBackend(artifact, { push = () => ({ saved: true }), fetchFails } = {}) {
  const calls = [];
  let current = clone(artifact);
  return {
    calls,
    provision: {
      async fetchArtifact(kind, id) { calls.push(['fetchArtifact', kind, id]); if (fetchFails) throw Object.assign(new Error('the form could not be read'), { code: 'READ_FAILED' }); return clone(current); },
      async getArtifact(kind, id) { calls.push(['getArtifact', kind, id]); return clone(current); },
      async addElement(kind, id, pointer, element, opts) {
        calls.push(['addElement', kind, id, pointer, clone(element), clone(opts)]);
        const rows = pointer.split('/').slice(1).reduce((n, p) => n[p], current);
        rows.splice(opts.position.index, 0, clone(element));
      },
      async updateElement(kind, id, pointer, value) {
        calls.push(['updateElement', kind, id, pointer, clone(value)]);
        const parts = pointer.split('/').slice(1);
        const last = parts.pop();
        parts.reduce((n, p) => n[p], current)[last] = clone(value);
      },
      async pushArtifact(kind, id) { calls.push(['pushArtifact', kind, id]); return push(); },
    },
  };
}

// The build's create port, as the step uses it: ids allocated in order, the add's execute run once with them.
function createsPort(calls) {
  let n = 0;
  return {
    async run(request, execute) {
      n += 1;
      calls.push(['creates.run', clone(request)]);
      const id = `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
      const result = await execute({ id, childIds: { cell: `cell-new-${n}`, control: `ctl-new-${n}` } });
      return { result };
    },
  };
}

function managedStore(calls, bindings = {}) {
  return { async lookup(kind, key) { calls.push(['managed.lookup', kind, key]); return Object.prototype.hasOwnProperty.call(bindings, key) ? clone(bindings[key]) : null; } };
}

// What a failure says, as plain data: the step's halt (BuildHalt) and a propagated failure alike.
function failureOf(error) {
  if (!error || typeof error !== 'object') return { thrown: String(error) };
  const out = { name: error.name, message: error.message };
  for (const k of ['code', 'phase', 'recoverable', 'retry', 'notApplied', 'embeds', 'transient']) if (error[k] !== undefined) out[k] = clone(error[k]);
  return out;
}

function stepCtx(backend, calls, { keyToId = { 'case-summary': PAGE, 'case-notes': OTHER_PAGE }, bindings, creates = true, managed = true, queue, formId = FORM } = {}) {
  const reports = [];
  const warnings = [];
  const ctx = {
    provision: backend.provision,
    formIdOf: (f) => { calls.push(['formIdOf', f.name]); return formId; },
    keyToId,
    ...(creates ? { creates: createsPort(calls) } : {}),
    ...(managed ? { managed: managedStore(calls, bindings) } : {}),
    publication: { queue: queue || (async (item) => { calls.push(['publication.queue', clone(item)]); }) },
    report: (embeds) => { reports.push(clone(embeds)); },
    warn: (line) => warnings.push(line),
    phase: 'pages',
  };
  return { ctx, reports, warnings };
}

const FIELD_ROWS = () => [field('new_name', 1), field('new_code', 2)];

// Each step case: the spec, the form as read, and the context options. The transcript is the requests in order, the reports, the
// warnings, and the answer or the failure.
const STEP_CASES = {
  'an embed is added below its field': () => ({ spec: specWith({ genPages: [{ ...EMBED, after: 'new_name', inputData: { mode: 'compact' } }] }), artifact: formArtifact(FIELD_ROWS()) }),
  'an embed is added at the end of its section': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()) }),
  'two embeds at one place keep the spec order': () => ({ spec: specWith({ genPages: [{ ...EMBED, after: 'new_name' }, { key: 'notes', page: 'case-notes', tab: 'tab_general', section: 'section_general', after: 'new_name' }] }), artifact: formArtifact(FIELD_ROWS()) }),
  'an embed already on the form is unchanged': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact([...FIELD_ROWS(), pageCell(3, PAGE)]) }),
  'an embed whose input changed is updated in place': () => ({ spec: specWith({ genPages: [{ ...EMBED, inputData: { mode: 'full' } }] }), artifact: formArtifact([...FIELD_ROWS(), pageCell(3, PAGE, { mode: 'compact' })]) }),
  'a bound embed whose page changed is retargeted': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact([...FIELD_ROWS(), pageCell(3, OTHER_PAGE)]), options: { bindings: { 'new_ticket|Main|Main#summary': { id: 'ctl-3', origin: 'created' } } } }),
  'a spec that removed every embed reads and writes nothing': () => ({ spec: specWith(), artifact: formArtifact([...FIELD_ROWS(), pageCell(3, PAGE)]) }),
  'a section that is not on the form is refused': () => ({ spec: specWith({ genPages: [{ ...EMBED, section: 'section_other' }] }), artifact: formArtifact(FIELD_ROWS()) }),
  'an after field that is not in the section is refused': () => ({ spec: specWith({ genPages: [{ ...EMBED, after: 'new_missing' }] }), artifact: formArtifact(FIELD_ROWS()) }),
  'a page this build has no id for is unknown': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), options: { keyToId: {} } }),
  'a form this build has not built is unknown': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), options: { formId: null } }),
  'no managed-binding store: every embed is unknown': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), options: { managed: false } }),
  'no create port: an add is refused': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), options: { creates: false } }),
  'a page shown twice on the form is refused': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact([...FIELD_ROWS(), pageCell(3, PAGE), pageCell(4, PAGE)]) }),
  'a section of unknown geometry is refused': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS(), { columns: 'x' }) }),
  'a push refused by value halts with the form push wording': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), backend: { push: () => ({ saved: false, error: { code: 'FORM_GENPAGE_TARGET_NOT_FOUND', message: 'The page is not in the environment.' } }) } }),
  'a push that throws carries the step result': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), backend: { push: () => { throw Object.assign(new Error('socket hang up'), { code: 'CONNECTION_ERROR' }); } } }),
  'a fresh read that fails propagates': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), backend: { fetchFails: true } }),
  'a publication queue that fails carries what was saved': () => ({ spec: specWith({ genPages: [EMBED] }), artifact: formArtifact(FIELD_ROWS()), options: { queue: async () => { throw Object.assign(new Error('queue full'), { code: 'QUEUE' }); } } }),
};

async function stepCase(api, make) {
  const { spec, artifact, options = {}, backend: backendOptions = {} } = make();
  const backend = formBackend(artifact, backendOptions);
  const { calls } = backend;
  const { ctx, reports, warnings } = stepCtx(backend, calls, options);
  let answer;
  let failure;
  try { answer = clone(await api.runFormPageEmbeds(spec, ctx)); } catch (error) { failure = failureOf(error); }
  return { calls: clone(calls), reports, warnings, ...(failure ? { failure } : { answer: answer === undefined ? 'undefined' : answer }) };
}

const VALIDATE_CASES = {
  'well formed': () => specWith({ genPages: [{ ...EMBED, after: 'new_name', inputData: { mode: 'compact', n: [1, null] } }] }),
  'no embed': () => specWith(),
  'placement unknown': () => specWith({ placement: 'dialog' }),
  'genPages not an array': () => specWith({ genPages: {} }),
  'not a Main form': () => specWith({ formType: 'QuickCreate', genPages: [EMBED] }),
  'unknown key': () => specWith({ genPages: [{ ...EMBED, Tab: 'x' }] }),
  'duplicate key': () => specWith({ genPages: [EMBED, { ...EMBED, page: 'case-notes' }] }),
  'page not declared': () => specWith({ genPages: [{ ...EMBED, page: 'nope' }] }),
  'page embedded twice': () => specWith({ genPages: [EMBED, { ...EMBED, key: 'again' }] }),
  'tab not on the form': () => specWith({ genPages: [{ ...EMBED, tab: 'tab_other' }] }),
  'after not a field': () => specWith({ genPages: [{ ...EMBED, after: 7 }] }),
  'inputData not JSON': () => specWith({ genPages: [{ ...EMBED, inputData: { n: Infinity } }] }),
  'form-only page with no embed': () => specWith({ placement: 'form', sitemap: false }),
  'form-only page also in the sitemap': () => specWith({ placement: 'form', genPages: [EMBED] }),
  'form-only page embedded': () => specWith({ placement: 'form', sitemap: false, genPages: [EMBED] }),
};

const PHASE_CASES = [
  ['solution', 'data-model', 'forms', 'app-shell'],
  ['forms'],
  ['forms', 'pages'],
  ['pages'],
  ['solution', 'data-model', 'sample-data'],
];

// FormXML as the SDK writes a page cell, with the pieces each case changes.
function formXml({ pageId = PAGE, input = '{"data":{"mode":"compact"}}', classid = '{F9A8A302-114E-466A-B582-6771B2AE0D92}', eol = '\n', twice = false, after = true } = {}) {
  const control = '<control id="{c1}" uniqueid="{8e1f0000-0000-4000-8000-000000000001}" classid="' + classid + '"/>';
  const pageRow = `<row><cell id="{p1}" rowspan="6">${control}</cell></row>`;
  const rows = `${after ? '<row><cell><control id="new_name" datafieldname="new_name"/></cell></row>' : ''}${pageRow}${twice ? pageRow : ''}`;
  const description = '<controlDescription forControl="{8e1f0000-0000-4000-8000-000000000001}"><customControl name="MscrmControls.UxAgentControl" formFactor="2"><parameters>'
    + `<RefId type="SingleLine.Text" static="true">${pageId}</RefId>${input === null ? '' : `<PageInput type="SingleLine.Text" static="true">${input}</PageInput>`}</parameters></customControl></controlDescription>`;
  return `<form>${eol}<tabs><tab name="tab_general"><columns><column><sections><section name="section_general"><rows>${rows}</rows></section></sections></column></columns></tab></tabs>${eol}<controlDescriptions>${description}</controlDescriptions></form>`;
}
const VERIFY_EMBED = { ...EMBED, after: 'new_name', inputData: { mode: 'compact' } };
const VERIFY_CASES = {
  'shown as declared': () => [formXml(), VERIFY_EMBED, PAGE],
  'CRLF line ends': () => [formXml({ eol: '\r\n', input: '{\r\n"data":{"mode":"compact"}}' }), VERIFY_EMBED, PAGE],
  'braced upper-case page id': () => [formXml({ pageId: `{${PAGE.toUpperCase()}}` }), VERIFY_EMBED, PAGE],
  'another page': () => [formXml({ pageId: OTHER_PAGE }), VERIFY_EMBED, PAGE],
  'input differs': () => [formXml({ input: '{"data":{"mode":"full"}}' }), VERIFY_EMBED, PAGE],
  'no input where one is declared': () => [formXml({ input: null }), VERIFY_EMBED, PAGE],
  'not the page control class': () => [formXml({ classid: '{00000000-0000-0000-0000-000000000000}' }), VERIFY_EMBED, PAGE],
  'shown twice': () => [formXml({ twice: true }), VERIFY_EMBED, PAGE],
  'no field above': () => [formXml({ after: false }), VERIFY_EMBED, PAGE],
  'unreadable form': () => ['<form><tabs>', VERIFY_EMBED, PAGE],
  'empty form': () => ['', VERIFY_EMBED, PAGE],
  'not a page id': () => [formXml(), VERIFY_EMBED, 'not-a-guid'],
};

// The whole table against one copy of the module (`api`: its exports).
async function formPageEmbedsTranscript(api) {
  const out = { validate: {}, phases: [], plan: {}, step: {}, verify: {}, requireApplied: {} };
  for (const [name, make] of Object.entries(VALIDATE_CASES)) out.validate[name] = clone(api.validateFormPageEmbeds(make()));
  const embedded = specWith({ genPages: [EMBED] });
  for (const phases of PHASE_CASES) {
    let answer;
    try { answer = { returned: api.requirePagesPhaseForEmbeds(embedded, phases) === undefined ? 'undefined' : 'value' }; } catch (error) { answer = { failure: failureOf(error) }; }
    out.phases.push({ phases, answer, missing: clone(api.pagesPhaseMissingForEmbeds(embedded, phases)) || null });
  }
  for (const [name, make] of Object.entries(STEP_CASES)) {
    const { spec, artifact, options = {} } = make();
    const backend = formBackend(artifact);
    const { ctx } = stepCtx(backend, backend.calls, options);
    const pageIdOf = (ref) => (Object.prototype.hasOwnProperty.call(ctx.keyToId, ref) ? ctx.keyToId[ref] : null);
    let plan;
    try { plan = clone(await api.planFormPageEmbeds(spec, { ...ctx, pageIdOf })); } catch (error) { plan = { failure: failureOf(error) }; }
    out.plan[name] = { plan, calls: clone(backend.calls) };
    out.step[name] = await stepCase(api, make);
  }
  for (const [name, make] of Object.entries(VERIFY_CASES)) out.verify[name] = clone(api.verifyFormPageEmbed(...make()));
  for (const [name, result] of Object.entries({
    'nothing missing': { saved: [{ key: 'k', kind: 'form-page-embed', action: 'add', id: 'c' }], refused: [], unknown: [] },
    'refused and unknown': { saved: [], refused: [{ key: 'a', kind: 'form-page-embed', reason: 'section-not-found' }], unknown: [{ key: 'b', kind: 'form-page-embed', reason: 'page-not-built' }] },
  })) {
    try { out.requireApplied[name] = { returned: clone(api.requireEmbedsApplied(result, 'forms')) }; } catch (error) { out.requireApplied[name] = { failure: failureOf(error) }; }
  }
  out.constants = { EMBED_KEYS: clone(api.EMBED_KEYS), PLACEMENTS: clone(api.PLACEMENTS), PAGE_ROWSPAN: api.PAGE_ROWSPAN };
  out.formEmbedsOfPage = clone(api.formEmbedsOfPage(specWith({ genPages: [EMBED] }), 'case-summary'));
  out.sitemapPageRefs = clone([...api.sitemapPageRefs(specWith({ genPages: [EMBED] }))]);
  return out;
}

module.exports = { formPageEmbedsTranscript };
