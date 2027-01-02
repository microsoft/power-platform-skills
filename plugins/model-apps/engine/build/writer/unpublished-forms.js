'use strict';
// A form or dashboard saved and not published: whether that is somebody's change, or nothing, or what this build's own earlier run sent. goes-live.js says which rows go live with the run, others-work.js asks.
//
// The platform names no account for a saved form or dashboard (a view and a chart have one: others-work.js), so this says "unpublished changes" and no more: they may be the maker's own.
//
// Each is read in both layers, and its form XML, its state, and its name and description in every language are compared: one that was undone by hand is still listed. NOTHING TO ASK, then, about a form whose two
// layers say the same; one that says what this build's own earlier run sent for it (state/form-writes.js); and one that was never published, which has no live version to replace. A form with
// `reconcile: "declared"` is judged by its own settlement, but only where that comes before any publish of its table and covers the change: the form is bound in the managed store, this run settles the spec's
// forms, and its tables are published after them. Else - a definition published by the data model, a first build over somebody's form, a deactivation, which no settlement compares - it is asked about like any other.
// What cannot be read or compared is a change. So is a form that holds captions in a language its published read does not carry (managed/formxml-layers.js): nothing shows whether those are live.
// A save made after the list was read is not seen, and neither is one between the build's own version check and its write: the service offers no condition for a saved form.
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { withMemorySdk } = require('../../transport/memory-sdk.js');
const { refusal, serviceFailure } = require('../../transport/retry-policy.js');
const { isDeclaredFormOn } = require('../../contract/form-order.js');
const { FORM_TYPE_CODE } = require('../../contract/app-spec.js');
const { formLayoutKey } = require('../../contract/form-layout-reconcile.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { canonicalJson } = require('../../contract/canonical.js');
const { unconfirmedWork } = require('../../support/unsynced-edits.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { publishedWords } = require('./goes-live.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').trim().toLowerCase();
const DASHBOARD = 0;
const ROW = '$select=formid,name,description,formxml,formactivationstate,type,objecttypecode,componentstate';
// Both layers of one form, or null when it was never published or has been published since the list was read.
async function layersOf(client, id) {
  const read = async (path, absent) => {
    const answer = await client.get(path);
    if (absent && answer && answer.status === 404) return null;
    if (!answer || !(answer.status >= 200 && answer.status < 300) || lower(Object(answer.body).formid) !== id || typeof answer.body.formxml !== 'string') throw serviceFailure(`HTTP ${answer && answer.status}`, { status: answer && answer.status });
    return answer.body;
  };
  const [saved, published] = await Promise.all([read(`/systemforms(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?${ROW}`), read(`/systemforms(${odataGuid(id)})?${ROW}`, true)]);
  return published && Number(saved.componentstate) !== 0 ? { saved, published } : null;
}

const said = (value) => (value === undefined || value === null ? '' : String(value)); // the service answers null for an empty description
const sameForm = (saved, other) => saved.name === other.name && said(saved.description) === said(other.description) && String(saved.formactivationstate) === String(other.formactivationstate) && saved.formxml === other.formxml;
// A form as the SDK lays it out, its XML attributes in one order: it keeps those it has no place for as `a: [[name, value], ...]`, in the order of the text, which says nothing.
const isAttribute = (one) => Array.isArray(one) && one.length === 2 && one.every((part) => typeof part === 'string');
function anyOrder(part, key) {
  if (Array.isArray(part)) return key === 'a' && part.every(isAttribute) ? [...part].sort(([a], [b]) => (a < b ? -1 : 1)) : part.map((one) => anyOrder(one));
  return part && typeof part === 'object' ? Object.fromEntries(Object.entries(part).map(([name, value]) => [name, anyOrder(value, name)])) : part;
}

// Whether the saved form is what a build of this workspace sent (`sends`, the last two). The service answers form XML in words of its own (other attributes, another order), so the two are laid out as
// the SDK lays a form out, in memory, and those are compared. What the build did not send has to be as it is published.
async function sentByUs({ saved, published }, sends, { makerSdk: { load }, env, language }) {
  const wanted = sends.map((sent) => ({ ...published, ...sent })).filter((row) => row.name === saved.name && said(row.description) === said(saved.description) && String(row.formactivationstate) === String(saved.formactivationstate));
  if (!wanted.length) return false;
  const laidOut = (row) => withMemorySdk(load().createMakerSdk, { instanceUrl: env, language,
    httpClient: { get: async () => ({ status: 200, headers: {}, body: { ...row, '@odata.etag': 'W/"1"' } }) } }, async (sdk) => {
    const kind = Number(saved.type) === DASHBOARD ? 'dashboard' : 'form';
    await familiesOf(sdk).session.fetchArtifact(kind, lower(saved.formid));
    const form = await familiesOf(sdk).session.getArtifact(kind, lower(saved.formid));
    if (!form || !Object.values(form).some((part) => Array.isArray(part))) throw refusal('the form cannot be laid out');
    return canonicalJson(anyOrder(form));
  });
  const now = await laidOut(saved);
  for (const row of wanted) if (row.formxml === saved.formxml || await laidOut({ ...saved, formxml: row.formxml }) === now) return true;
  return false;
}

/**
 * `{ notes, judge(row, phase) }`. `notes` keeps what this run writes on forms (state/form-writes.js). `judge` answers, for a listed form or dashboard, null: nothing to ask; `'settled'`: left to its own
 * settlement, as long as no publish of its table comes first; or `{ was?, laidOut? }`: an unpublished change, with the name it is published under when that is another, and whether the App Spec lays this form
 * out itself, and so puts the parts it names back whatever is approved.
 */
function createFormsJudge(callInputs, attemptState) {
  const { spec, opts, provision, has, publish, ports } = callInputs;
  const { bindingGroups } = attemptState;
  const client = () => requestClientOf(provision);
  const notes = ports.formWrites && ports.formWrites.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, app: require('../../contract/app-unique-name.js').appUniqueName(spec) });
  // The forms a managed group of a declaration of this spec is bound to, whose settlement stops at a saved change it did not make (managed/managed-feature-contract.js publishManagedScope).
  const bound = () => {
    const declared = new Set((spec.forms || []).filter(isDeclaredFormOn).map(formLayoutKey));
    const store = declared.size && bindingGroups && bindingGroups.store;
    return new Set(store ? store.snapshot().units().filter((unit) => !unit.invalid && unit.family === 'form' && declared.has(unit.key) && unit.group && unit.group.root).map((unit) => lower(unit.group.root.id)) : []);
  };
  // Whether this is the form an earlier build was stopped while it created, and the forms step of this run takes up again: it checks the form against what was sent before it changes or publishes
  // anything, and says what to copy and delete when they differ (run-form-reconcile.js takeInterruptedCreate). Only the form that step finds: by its pinned id, or by its name, which it reads published.
  const resumedCreate = async ({ id, table }, { saved, published }) => {
    const finds = (form) => lower(form.entity) === table && lower(form.name) === lower(published.name) && lower(saved.name) === lower(published.name)
      && FORM_TYPE_CODE[form.formType || 'Main'] === Number(saved.type) && (!form.formId || lower(form.formId) === id) && !isDeclaredFormOn(form);
    if (opts.changedOnly || !(spec.forms || []).some((form) => form && finds(form))) return false;
    try { return !!(await unconfirmedWork(provision, 'form', id)).draft; } catch { return true; } // a copy nobody can read stops that step too
  };
  // Whether that settlement comes before any publish of the table: not of the data model's own, and not where each step publishes what it saved (no publish phase).
  const settlesFirst = (phase) => phase !== 'data-model' && has('forms') && has('publish') && publish;

  const layoutOf = ({ id, table }, names) => (spec.forms || []).some((form) => form && Array.isArray(form.tabs) && lower(form.entity) === table && (form.formId ? lower(form.formId) === id : names.includes(lower(form.name))));

  async function judge(row, phase) {
    try {
      const layers = await layersOf(client(), row.id);
      if (!layers) return null;
      const words = await publishedWords(client(), row, layers.saved);
      const published = { ...layers.published, ...words };
      if (words && sameForm(layers.saved, published)) return null;
      if (settlesFirst(phase) && String(layers.saved.formactivationstate) === String(layers.published.formactivationstate) && (bound().has(row.id) || await resumedCreate(row, layers))) return 'settled';
      const sends = notes ? notes.of(row.id) : [];
      if (words && sends.length && await sentByUs({ saved: layers.saved, published }, sends, { makerSdk: ports.makerSdk, env: opts.env, language: opts.preResolvedLanguageCode || opts.languageCode }).catch(() => false)) return null;
      const was = layers.published.name;
      return { ...(was !== layers.saved.name ? { was } : {}), ...(layoutOf(row, [lower(was), lower(layers.saved.name)]) ? { laidOut: true } : {}) };
    } catch { return {}; }
  }
  return { notes, judge };
}

module.exports = { createFormsJudge };
