'use strict';
// What is on a form: its sub-grids, quick views, event handlers and, on an automatic layout, its fields (features/forms/form-parts.js). That a form
// is there says nothing of them, and the topology check (form-label-checks.js) holds only the fields of a declared layout.
//
// A part that is missing FAILS only where the spec names it itself and both layers of exactly this form answered without it. Everything less certain
// is a warning or is said as not compared:
//   - a field of an automatic layout, or a sub-grid only `autoSubgrids` adds: a warning, because the build chose it, not the author;
//   - in the saved form and not in the published one: saved, not published yet;
//   - an answer that is not this form's, is incomplete, cannot be read as one XML document, or changed while verify read: not compared.
// What is on a form beside what the spec asks for is never mentioned, and neither is a part that is switched off, moved or shows another view.
//
// Verify ALONE compares with the spec as it is now. So it also fails an app whose earlier build left a named part out and still ended well (a
// sub-grid whose child had no view yet): users do not have it, and the next build adds it.
// The verify a BUILD ends with judges only the forms that build sent, and of them only the parts it sent (createFormWrites).

const { readXmlElements } = require('../codec/strict-xml.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { controlKey, KEY, partsOfSpec } = require('../features/forms/form-parts.js');
const { eventHandlerKey } = require('../features/forms/artifact-intent.js');

// How long the verify of a build waits before it asks for the published form again: a publish can be answered before every read shows it.
const PUBLISHED_AGAIN_MS = Object.freeze([2000, 4000]);

const READ = new Set(['form', 'control', 'relationshipname', 'quickforms', 'event', 'handler']);
const GUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;

// The parts a FormXML document holds: { ok: true, keys, quickViews: Map(lookup -> Set(form ids)) }, or { ok: false, why }. Read with the one strict
// reader, so that what stands in a comment or a quoted value is never an element. The body, the header and the footer all count. E.g.
//   <form>...<cell id="{..}"><control id="new_cost" classid="{..}" datafieldname="new_cost" /></cell>...
//     <control id="Tasks" classid="{E7A81278-...}"><parameters><RelationshipName>new_ticket_new_task</RelationshipName>...</parameters></control>
//     <control id="card" classid="{5C5600E0-...}" datafieldname="new_taskid"><parameters><QuickForms>&lt;QuickFormIds&gt;&lt;QuickFormId
//       entityname="new_task"&gt;1111...&lt;/QuickFormId&gt;&lt;/QuickFormIds&gt;</QuickForms></parameters></control>
//   <events><event name="onchange" attribute="new_cost"><Handlers><Handler functionName="App.sum" libraryName="new_app.js" .../></Handlers></event></events>
// Two sibling events have the same path, so a handler belongs to the event whose span it is in, and a parameter to the control it is in.
function readFormParts(xml) {
  const read = readXmlElements(xml, (name) => READ.has(name.toLowerCase()), { spans: true });
  if (!read.ok) return { ok: false, why: 'its form XML could not be read as one document' };
  const [root] = read.elements;
  if (!root || root.name.toLowerCase() !== 'form' || root.path !== '') return { ok: false, why: 'the answer holds no form' };
  const found = [];
  const quickViews = new Map();
  const attr = (element, name) => element.attrs[Object.keys(element.attrs).find((key) => key.toLowerCase() === name)];
  const text = (element) => xml.slice(element.start, element.end).replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]*>/g, '').trim();
  let control = null;
  let event = null;
  const close = () => {
    const key = control && controlKey(control);
    if (key) found.push(key);
    control = null;
  };
  for (const element of read.elements) {
    if (control && element.start >= control.end) close();
    if (event && element.start >= event.end) event = null;
    const name = element.name.toLowerCase();
    if (name === 'control' && /(?:^|\/)cell$/i.test(element.path)) {
      close();
      // The fields the process bar repeats in the header (`header_process_<column>`) come and go with the flow: they are not the form's.
      const own = !/^header_process_/i.test(attr(element, 'id') || '');
      control = { end: element.end, classId: attr(element, 'classid'), fieldName: own ? attr(element, 'datafieldname') : undefined };
    } else if (name === 'relationshipname' && control) control.relationshipName = text(element);
    else if (name === 'quickforms' && control && control.fieldName) {
      const lookup = control.fieldName.toLowerCase();
      quickViews.set(lookup, new Set([...(quickViews.get(lookup) || []), ...(xml.slice(element.start, element.end).toLowerCase().match(GUID) || [])]));
    } else if (name === 'event') event = { end: element.end, name: attr(element, 'name'), attribute: attr(element, 'attribute') };
    else if (name === 'handler' && event) found.push(KEY.handler(eventHandlerKey({ event: event.name, attribute: event.attribute, function: attr(element, 'functionname'), library: attr(element, 'libraryname') })));
  }
  close();
  return { ok: true, keys: new Set(found), quickViews };
}

// One layer of exactly this form, read past every cache - 'saved' or 'published' - after a wait, when one is given (`setTimer(fn, delayOf)`).
//   GET /systemforms(<id>)?$select=formid,formxml                                                                 published
//   GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml                    saved
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
// { ok: true, xml } only for a 200 that is this form with its XML. Anything else is { ok: false, why } and proves nothing of what is on the form.
async function readFormLayer(client, formId, layer, afterMs, setTimer) {
  if (afterMs) await new Promise((resolve) => { setTimer(resolve, () => afterMs); });
  const bare = (id) => String(id || '').toLowerCase().replace(/[{}]/g, '');
  let res;
  try {
    res = await client.get(`/systemforms(${odataGuid(formId)})${layer === 'saved' ? '/Microsoft.Dynamics.CRM.RetrieveUnpublished()' : ''}?$select=formid,formxml`);
  } catch (error) {
    return { ok: false, why: String((error && error.code) || 'no answer') };
  }
  if (!res || res.status !== 200) return { ok: false, why: `HTTP ${res && res.status}` };
  const { formid, formxml } = res.body || {};
  if (bare(formid) !== bare(formId)) return { ok: false, why: 'the answer is not this form' };
  return typeof formxml === 'string' && formxml ? { ok: true, xml: formxml } : { ok: false, why: 'the answer holds no form XML' };
}

// Whether a build of this spec, now, would still leave the part out: '' where it adds it, the reason where it does not, null where that cannot be said.
// `tabs`: the form's tabs as the topology reader gives them; `viewOf` resolves a sub-grid's view as the build does (subgrid-checks.js).
async function stillLeftOut(part, { tabs, viewOf }) {
  const sections = tabs.flatMap((tab) => (tab.columns || []).flatMap((column) => column.sections || []));
  if (part.subgrid) {
    if (!tabs.some((tab) => (tab.columns || []).length)) return 'the form has no tab to put it in';
    const view = await viewOf(part.subgrid);
    if (view.id || view.missing) return ''; // a view the spec declares and the environment lacks is made by that build first
    return view.none ? 'its table has no view to show' : null;
  }
  if (part.quickView && !sections.length) return 'the form has no section to put it in';
  return '';
}

/**
 * Judges one form. Answers { failed, warned, unverified }: what to say, each a list of texts, all empty for a form that has what the spec asks for. Such a
 * form is answered at once, not by a promise, so that looking at it changes neither what a pass asks nor when.
 * @param {object} args `spec`, `form` and its `id`; `xml`, the published form as the pass read it; `tabs`, that form's topology; `layer(id, layer,
 *   afterMs)`, a read of one layer past every cache; `writes`, what the build sent for this form (a build's verify alone), `inline`; `judged`, the
 *   fields another check already answers for; `quickViewId(quickView)`, the id of the form a quick view is to show, null where it is not known, or a
 *   promise of it; `viewOf`; `again`, the waits
 */
function checkFormContent({ spec, form, id, xml, tabs, layer, inline, writes, judged, quickViewId, viewOf, again = PUBLISHED_AGAIN_MS }) {
  const out = { failed: [], warned: [], unverified: [] };
  const ofThisRun = writes && writes.id === String(id).toLowerCase().replace(/[{}]/g, '') ? writes : undefined;
  if (inline && !ofThisRun) return out;
  const wanted = partsOfSpec(spec, form).filter((part) => !(part.field && judged.has(part.field)));
  if (!wanted.length) return out;
  const published = readFormParts(xml);
  if (!published.ok) { out.unverified.push(`what is on it was not compared: ${published.why}`); return out; }

  const shown = wanted.filter(({ quickView, key }) => quickView && published.keys.has(key) && published.quickViews.get(String(quickView.lookup).toLowerCase()));
  const targets = shown.map(({ quickView }) => quickViewId(quickView));
  const showsAnother = (ids) => shown.forEach(({ quickView, what }, i) => {
    const there = published.quickViews.get(String(quickView.lookup).toLowerCase());
    if (ids[i] && there.size && !there.has(ids[i])) out.warned.push(`${what} shows another form than '${quickView.form}'; a build does not change that \u2014 remove it in the designer and build again to have the one the App Spec names`);
  });

  let missing = wanted.filter(({ key }) => !published.keys.has(key));
  if (inline) {
    for (const { key, what, named } of missing) {
      const why = ofThisRun.keys.has(key) ? undefined : ofThisRun.leftOut.get(key);
      if (named && why && !why.said) out.warned.push(`${what} was left out: ${why.why}`);
    }
    missing = missing.filter(({ key }) => ofThisRun.keys.has(key));
  }
  if (!missing.length && !targets.some((target) => target && typeof target.then === 'function')) { showsAnother(targets); return out; }
  return settleMissing({ out, wanted, published, missing, showsAnother, targets, id, tabs, layer, inline, ofThisRun, viewOf, again });
}

// The rest, where something is missing: both layers are asked for, and only then is anything said of it.
async function settleMissing({ out, wanted, published, missing, showsAnother, targets, id, tabs, layer, inline, ofThisRun, viewOf, again }) {
  showsAnother(await Promise.all(targets));
  if (!missing.length) return out;
  const look = async (which, afterMs) => {
    const answer = await layer(id, which, afterMs);
    if (!answer.ok) return { why: `the ${which} form could not be read (${answer.why})` };
    const parts = readFormParts(answer.xml);
    return parts.ok ? parts : { why: `the ${which} form: ${parts.why}` };
  };
  const saved = await look('saved');
  let now = await look('published');
  // Saved, and not in the published answers yet: a build asks again for a moment before it says so.
  for (const ms of inline && saved.keys ? again : []) {
    if (!now.keys || !missing.some(({ key }) => saved.keys.has(key) && !now.keys.has(key))) break;
    now = await look('published', ms);
  }
  const unread = saved.why || now.why;
  // The two published answers must agree on everything asked for, or somebody is at work on the form.
  const moved = now.keys && wanted.some(({ key }) => published.keys.has(key) !== now.keys.has(key));
  const absent = [];
  const waiting = [];
  const undecided = [];
  for (const part of missing) {
    if (unread) undecided.push(part);
    else if (saved.keys.has(part.key)) { if (!now.keys.has(part.key)) waiting.push(part); } else if (moved) undecided.push(part);
    else absent.push(part);
  }
  const list = (parts) => parts.map(({ what }) => what).join('; ');
  if (undecided.length) out.unverified.push(`not compared: ${list(undecided)} (${unread || 'the form was changed while it was read \u2014 run verify again'})`);
  if (waiting.length) out.warned.push(`saved, not published yet: ${list(waiting)} \u2014 users do not see it until the form's table is published`);

  const lacking = [];
  for (const part of absent) {
    if (!part.named) { lacking.push(part); continue; }
    if (inline) {
      if (ofThisRun.rewritten) out.warned.push(`${part.what} was sent and is not on the form; the form was written again after that, so this build cannot say why \u2014 build again`);
      else out.failed.push(part);
      continue;
    }
    const why = await stillLeftOut(part, { tabs, viewOf });
    if (why === null) out.unverified.push(`not compared: ${part.what} (whether a build can add it now could not be read)`);
    else if (why) out.warned.push(`${part.what} is not on the form, and a build would leave it out: ${why}`);
    else out.failed.push(part);
  }
  if (lacking.length) out.warned.push(`not on the form: ${list(lacking)} \u2014 the next build that runs the forms step adds ${lacking.length === 1 ? 'it' : 'them'}`);
  if (out.failed.length) {
    out.failed = [inline
      ? `missing although this build sent it: ${list(out.failed)} \u2014 neither the saved nor the published form has it; build again`
      : `missing: ${list(out.failed)} \u2014 neither the saved nor the published form has it, so users do not. The App Spec names it and the next build adds it; an earlier build may have left it out and ended well`];
  }
  return out;
}

module.exports = { checkFormContent, readFormParts, readFormLayer };
