'use strict';
// What is on a form: its sub-grids, quick views, event handlers and, on an automatic layout, its fields (features/forms/form-parts.js). That a form
// is there says nothing of them, and the topology check (form-label-checks.js) holds only the fields of a declared layout.
//
// A part that is missing FAILS only where the spec names it itself and both layers of exactly this form answered without it. Everything less certain
// is a warning or is said as not compared:
//   - an event handler, where verify runs alone: a warning. 2.32.0 and older could leave a second `onchange` handler out and end well, and an app that
//     passed before an update of the plugin must not fail after it. A full build adds it;
//   - a field of an automatic layout, or a sub-grid only `autoSubgrids` adds: a warning, because the build chose it, not the author;
//   - in the saved form and not in the published one: saved, not published yet;
//   - an answer that is not this form's, is incomplete or cannot be read as one XML document, or two answers of one layer that differ: not compared.
// What is on a form beside what the spec asks for is never mentioned, and neither is a part that is moved or shows another view. A handler the spec has
// running and the published form has switched off is a warning, in verify alone: no build sets that back, so only the maker can.
//
// Verify ALONE compares with the spec as it is now. So it also fails an app whose earlier build left a named part out and still ended well (a
// sub-grid whose child had no view yet): users do not have it, and the next build adds it.
// The verify a BUILD ends with judges only the forms whose XML that build sent and the service saved, and of them only the parts one of those requests
// carried (form-writes.js).

const { odataGuid } = require('../contract/odata-guid.js');
const { partsOfSpec, readFormParts } = require('../features/forms/form-parts.js');

// How long the verify of a build waits before it asks for a form again: a write or a publish can be answered before every read shows it.
const PUBLISHED_AGAIN_MS = Object.freeze([2000, 4000]);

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

const listOf = (parts) => parts.map(({ what }) => what).join('; ');

/**
 * Judges one form. Answers { failed, warned, unverified }: what to say, each a list of texts, all empty for a form that has what the spec asks for. Such a
 * form is answered at once, not by a promise, so that looking at it changes neither what a pass asks nor when.
 * @param {object} args `spec`, `form` and its `id`; `xml`, the published form as the pass read it; `tabs`, that form's topology; `layer(id, layer,
 *   afterMs)`, a read of one layer past every cache; `ofAnother`, whether that first answer was another form's row; `writes`, what the build sent for this form (a build's verify alone), `inline`; `judged`, the
 *   fields another check already answers for; `quickViewId(quickView)`, the id of the form a quick view is to show, null where it is not known, or a
 *   promise of it; `viewOf`; `again`, the waits
 */
function checkFormContent({ spec, form, id, xml, ofAnother, tabs, layer, inline, writes, judged, quickViewId, viewOf, again = PUBLISHED_AGAIN_MS }) {
  const out = { failed: [], warned: [], unverified: [] };
  const ofThisRun = writes && writes.id === String(id).toLowerCase().replace(/[{}]/g, '') ? writes : undefined;
  if (inline && !ofThisRun) return out;
  const wanted = partsOfSpec(spec, form).filter((part) => !(part.field && judged.has(part.field)));
  if (!wanted.length) return out;
  const notCompared = (why) => { out.unverified.push(`what is on it was not compared: ${why}`); return out; };
  if (ofAnother) return notCompared('the answer is not this form');
  if (inline && ofThisRun.unreadable) return notCompared('what this build sent for it could not be read');
  const published = readFormParts(xml);
  if (!published.ok) return notCompared(published.why);

  const shown = wanted.filter(({ quickView, key }) => quickView && published.keys.has(key) && published.quickViews.get(String(quickView.lookup).toLowerCase()));
  const targets = shown.map(({ quickView }) => quickViewId(quickView));
  const showsAnother = (ids) => shown.forEach(({ quickView, what }, i) => {
    const there = published.quickViews.get(String(quickView.lookup).toLowerCase());
    if (ids[i] && there.size && !there.has(ids[i])) out.warned.push(`${what} shows another form than '${quickView.form}'; a build does not change that \u2014 remove it in the designer and build again to have the one the App Spec names`);
  });

  const asleep = inline ? [] : wanted.filter(({ key, handler }) => handler && handler.enabled !== false && published.off.has(key));
  const one = asleep.length === 1;
  if (asleep.length) {
    out.warned.push(`on the form and switched off, so ${one ? 'it does' : 'they do'} not run: ${listOf(asleep)} \u2014 a build does not switch ${one ? 'it' : 'them'} on: do that in the form designer, or state "enabled": false in the App Spec if ${one ? 'it is' : 'they are'} meant to be off`);
  }

  let missing = wanted.filter(({ key }) => !published.keys.has(key));
  if (inline) {
    for (const { key, what, named } of missing) {
      const why = ofThisRun.earlier.has(key) ? undefined : ofThisRun.leftOut.get(key);
      if (named && why && !why.said) out.warned.push(`${what} was left out: ${why.why}`);
    }
    missing = missing.filter(({ key }) => ofThisRun.earlier.has(key));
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
  let saved = await look('saved');
  let now = await look('published');
  const read = { saved: [saved], published: [published, now] };
  // A read right after a write can be answered from before it, of either layer. So a build asks again for a moment, the layer that lacks a part it sent, and the
  // published one for a part that is saved.
  // The known limit: both layers old through all three looks still fails. The saved one was measured to show a write at once, and "not compared" here would let no lost part fail.
  for (const ms of inline ? again : []) {
    if (!saved.keys || !now.keys) break;
    const lacks = (layer, { key }) => !layer.keys.has(key) && (ofThisRun.keys.has(key) || (layer === now && saved.keys.has(key)));
    const [askSaved, askPublished] = [saved, now].map((layer) => missing.some((part) => lacks(layer, part)));
    if (!askSaved && !askPublished) break;
    if (askSaved) read.saved.push(saved = await look('saved', ms));
    if (askPublished) read.published.push(now = await look('published', askSaved ? undefined : ms));
  }
  const unread = saved.why || now.why;
  // Every answer of a layer must say the same of everything asked for, or somebody is at work on the form, or its new version is still being handed out.
  const differs = ({ key }) => Object.values(read).some(([first, ...later]) => later.some((answer) => answer.keys && first.keys && answer.keys.has(key) !== first.keys.has(key)));
  const moved = wanted.some(differs);
  const absent = [];
  const waiting = [];
  const undecided = [];
  for (const part of missing) {
    if (unread) undecided.push(part);
    else if (saved.keys.has(part.key)) { if (!now.keys.has(part.key)) (differs(part) ? undecided : waiting).push(part); } else if (moved) undecided.push(part);
    else absent.push(part);
  }
  if (undecided.length) out.unverified.push(`not compared: ${listOf(undecided)} (${unread || 'the form was not the same each time it was read \u2014 run verify again'})`);
  if (waiting.length) out.warned.push(`saved, not published yet: ${listOf(waiting)} \u2014 users do not see it until the form's table is published`);

  const lacking = [];
  const unwired = [];
  for (const part of absent) {
    if (!part.named) { lacking.push(part); continue; }
    if (inline) {
      if (!ofThisRun.keys.has(part.key)) out.warned.push(`${part.what} was sent and is not on the form: when this build wrote the form again later, it was no longer there \u2014 build again`);
      else if (ofThisRun.uncertain) out.warned.push(`${part.what} was sent and is not on the form; a later write of the form got no clear answer and may have replaced it \u2014 build again`);
      else out.failed.push(part);
      continue;
    }
    if (part.handler) { unwired.push(part); continue; }
    const why = await stillLeftOut(part, { tabs, viewOf });
    if (why === null) out.unverified.push(`not compared: ${part.what} (whether a build can add it now could not be read)`);
    else if (why) out.warned.push(`${part.what} is not on the form, and a build would leave it out: ${why}`);
    else out.failed.push(part);
  }
  if (unwired.length) out.warned.push(`not on the form, so ${unwired.length === 1 ? 'it does' : 'they do'} not run: ${listOf(unwired)} \u2014 a full build adds ${unwired.length === 1 ? 'it' : 'them'}`);
  if (lacking.length) out.warned.push(`not on the form: ${listOf(lacking)} \u2014 the next build that runs the forms step adds ${lacking.length === 1 ? 'it' : 'them'}`);
  if (out.failed.length) {
    out.failed = [inline
      ? `missing although this build sent it: ${listOf(out.failed)} \u2014 neither the saved nor the published form has it; run verify again, and if it still says so, build again`
      : `missing: ${listOf(out.failed)} \u2014 neither the saved nor the published form has it, so users do not. The App Spec names it and the next build adds it; an earlier build may have left it out and ended well`];
  }
  return out;
}

module.exports = { checkFormContent, readFormLayer };
