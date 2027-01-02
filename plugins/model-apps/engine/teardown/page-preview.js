'use strict';
// The teardown preview's page step, shared by the command line's runner (scripts/host/sdk-teardown.js) and the engine's read-only preview
// (engine/operations/app-teardown-plan.js), so both find the same pages and say the same about each:
//   resolvePageCandidates   which generative pages this app's build made and the teardown would delete, which it would keep and why - the
//                           genpage step's resolution (its reasons are at KIND_HANDLERS.genpage in scripts/host/sdk-teardown.js)
//   dryRunFormBlockers      the pages a form embeds, which the apply would refuse to delete, read with the caller's form scan
//   previewLines            the preview's lines and errors
// The page-ownership records are the caller's: `readers.ownership()` answers { created, teardown } and `readers.pendingCreations()` a Map of
// key -> pending entries (scripts/host/page-ownership-records.js says what each record is), each at once or as a promise. The command line reads them
// from the disk at once; the engine reads them through a read-only records view (features/pages/ownership-records.js).
const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { errMsg } = require('../support/err-msg.js');
const { isThenable } = require('../support/thenable.js');
const { odataLit } = require('../contract/odata.js');
const { FORM_GUID_RE } = require('../contract/app-spec.js');
const { parseManifestBase64 } = require('../features/pages/manifest.js');
const { unescapePacName } = require('../features/pages/page-folder.js');
const { savedPageRows, currentLayerRow } = require('../managed/app-components.js');
const { fetchSitemap, navigationProof } = require('../features/app/sitemap-pages.js');
const { formText } = require('../features/forms/page-reference-guard.js');
const { commandBarPreview } = require('../features/commands/bar-scope.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

async function resolvePageCandidates(sdk, target, readers) {
  // The command line's readers answer at once and the engine's (features/pages/ownership-records.js) later: only a thenable is awaited,
  // so the command line's preview keeps its microtask schedule (scripts/tests/teardown-plan-schedule.test.js pins it).
  let ownership = readers.ownership();
  if (isThenable(ownership)) ownership = await ownership;
  // A create this app started and never acknowledged leaves a "pending" record under the id it used. The page it was sending may exist by now - the answer was lost, or the key was
  // bound to another page so no later build resumed it, and the request landed late - and then nothing else names it: no manifest entry, no receipt. The record is how it is found.
  let pendingCreations = readers.pendingCreations();
  if (isThenable(pendingCreations)) pendingCreations = await pendingCreations;
  if (typeof familiesOf(sdk).records.queryRecords !== 'function') {
    if (ownership.created.length || ownership.teardown.length || pendingCreations.size) throw new Error('cannot read pages while local ownership records remain');
    return [];
  }
  // The manifest lives in a web resource this same teardown deletes later (web-resources phase),
  // so it is still readable here. runTeardown keeps it when this step fails, so a re-run can read
  // it again.
  let manifest = null;
  try {
    const rows = await familiesOf(sdk).records.queryRecords('webresource', {
      select: ['content'],
      filter: `name eq '${odataLit(target.manifestName)}'`,
      top: 1,
    });
    if (rows && rows[0]) {
      manifest = parseManifestBase64(rows[0].content);
      if (!manifest) throw new Error('the stored manifest is unreadable');
    }
  } catch (err) {
    // A failed read deletes nothing - a page we cannot prove we authored is never deleted - but it
    // is a FAILED step, not "no pages". Read as an empty resolution, the step reported clean, the
    // web-resources phase then deleted the manifest, and every later run found nothing: the pages
    // stayed behind for good. As a failure, the manifest and the solution are kept for a re-run.
    // `failClosed` stops runTeardown's not-found shortcut from turning a proxy's 404 back into "none".
    // (No manifest row at all is different: the app never recorded a page, so [] is the truth.)
    const e = new Error(`could not read the page manifest '${target.manifestName}' (${errMsg(err)}) \u2014 no page is deleted; re-run the teardown`);
    e.failClosed = true;
    throw e;
  }
  const candidateMap = new Map();
  for (const p of (manifest && manifest.pages) || []) {
    if (p && typeof p.pageId === 'string' && FORM_GUID_RE.test(p.pageId)) {
      candidateMap.set(p.pageId.toLowerCase(), { id: p.pageId, key: p.key, name: p.name || p.key || p.pageId });
    }
  }
  // A create can precede remote manifest persistence, and a teardown can outlive app deletion.
  // Local records keep those ids discoverable without trusting an edited remote manifest.
  for (const r of [...ownership.created, ...ownership.teardown]) {
    if (!candidateMap.has(r.pageId)) candidateMap.set(r.pageId, { id: r.pageId, key: r.key, name: r.name });
  }
  // The names each pending create sent under its id. A page found under such an id is deleted only when its stored name is one of them - the corroboration a receipt gets, for the
  // same reason: the id is one this app's build minted and told nobody, and the name is what it gave the page. The record alone authorizes nothing, and a page named otherwise
  // is kept. An id the record names that is NOT in the environment is not reported as gone and its record is not consumed (see runTeardown): the request may still land.
  // A record this user's own account does not know proves nothing by itself (state/page-ownership-records.js, THE SECOND PROOF): the workspace may be somebody else's work.
  // It counts when the app's own manifest, which is in the environment, lists the same page under the same key. A pending create is never in the manifest.
  const listed = new Set(((manifest && manifest.pages) || []).filter((p) => p && typeof p.pageId === 'string').map((p) => JSON.stringify([p.key, p.pageId.toLowerCase()])));
  const counts = (r) => r.unvouched !== true || listed.has(JSON.stringify([r.key, r.pageId]));
  const sentNames = new Map();
  const pendingOnly = new Map();
  const doubted = new Set([...ownership.created, ...ownership.teardown].filter((r) => !counts(r)).map((r) => r.pageId));
  // The pages something other than such a record names. Only these does the app's navigation prove: it also shows pages of other apps, and no page is looked at for being in it.
  const known = new Set([...[...listed].map((entry) => JSON.parse(entry)[1]), ...[...ownership.created, ...ownership.teardown].filter(counts).map((r) => r.pageId)]);
  for (const [key, entries] of pendingCreations) {
    for (const entry of entries) {
      sentNames.set(entry.pageId, new Set(entry.unvouched ? [] : entry.sent.map((s) => s.name)));
      if (entry.unvouched) doubted.add(entry.pageId); else known.add(entry.pageId);
      if (!candidateMap.has(entry.pageId)) pendingOnly.set(entry.pageId, { id: entry.pageId, key, name: entry.sent[0].name, pending: true });
    }
  }
  const candidates = [...candidateMap.values()];
  const lookups = [...candidates, ...pendingOnly.values()];
  if (!lookups.length) return [];

  // Only pages that still exist (a re-run, or a maker deleting one by hand, is not a failure). A page exists when the SAVED layer holds it. A plain read of the page table answers the PUBLISHED
  // layer only, and a page that was created and never published - a build killed after the create change set, a publish that was refused and never finished, a standalone create nobody
  // published - has no row there: it was "not found" and kept, with its conversation messages, although this workspace's pending record or receipt names it. The saved layer is what the
  // build's own listing and apps.js read, so the three agree on which pages there are (savedPageRows says how).
  let byId;
  try {
    if (!requestClientOf(sdk) || typeof requestClientOf(sdk).get !== 'function') throw new Error('the pages cannot be read in their saved layer: no Dataverse client');
    // Read the row name, not the editable name carried by the manifest. A page with a pending edit is answered in both layers: its current one is the authored row.
    const found = await savedPageRows(requestClientOf(sdk), lookups.map((a) => a.id), { label: 'the generative pages' });
    byId = new Map([...found].map(([id, pageRows]) => [id, currentLayerRow(pageRows)]));
  } catch (err) {
    // Same as the manifest read above: not being able to look deletes nothing and fails the step,
    // so the manifest naming these pages survives for a re-run.
    const e = new Error(`could not check which of the ${lookups.length} page(s) in '${target.manifestName}' still exist (${errMsg(err)}) \u2014 no page is deleted; re-run the teardown. Candidates: ${lookups.map((p) => `${p.id} ${JSON.stringify(p.name)} (stored name unreadable)`).join('; ')}`);
    e.failClosed = true;
    e.candidates = lookups;
    throw e;
  }
  const present = lookups.filter((p) => byId.has(p.id.toLowerCase()));
  const absent = candidates.filter((p) => !byId.has(p.id.toLowerCase())).map((p) => ({ ...p, absent: true }));
  if (!present.length) return { items: [], kept: [], candidates: absent };
  const published = target.appUnique ? await fetchSitemap(sdk, target.appUnique) : { ok: false, reason: 'app identity unavailable' };
  // Proof is this app's navigation in either layer: a page saved into the app designer's navigation is
  // this app's before it is published, and a download writes it from that layer (navigationProof). The
  // current layer is read only when the published one leaves a present page unproven. Unlike the build,
  // teardown may take the saved layer as proof: a DELETE of a page another app's saved navigation still
  // references is refused by the platform (see isDependencyBlocked), and that refusal is a skip here.
  // A page is in that navigation when an ENTRY of it names the page (navigationProof reads the entries of the sitemap, not the
  // text of its XML): a GenPageId in a comment or a CDATA section names none, and a single-quoted one does.
  // An app that was never published has no published layer at all - the plain read of it answers "not found",
  // as it does for an app that is gone - so its saved navigation is the only proof there is: navigationProof
  // looks for the app in its saved layer, and reads its navigation there when it finds it (`neverPublished`).
  const membership = await navigationProof(sdk, target.appUnique, published, present.map((p) => p.id));
  const savedNavUnread = !!(membership.currentNavigation && !membership.currentNavigation.ok);
  const unreadDraft = savedNavUnread
    ? ` (the app's saved but unpublished navigation could not be read: ${membership.currentNavigation.reason})`
    : '';
  // Confirmed app absence permits only local proof, never a name-only substitute for navigation.
  const sitemapReadable = membership.ok || membership.reason === 'app-not-found';
  // An app with no published layer has only its saved navigation, so that is what could not be read: "app sitemap unreadable (appmodule-query-failed)" alone would send an operator looking for a
  // published sitemap that was never going to be there. A published app's message is exactly what it was.
  const sitemapUnread = sitemapReadable ? '' : `app sitemap unreadable (${membership.neverPublished ? 'the app was never published, so its navigation is the one it saved, and that could not be read: ' : ''}${membership.reason}${membership.detail ? `: ${membership.detail}` : ''})`;
  const placed = new Set(membership.ok ? membership.ids : []);
  const specNames = new Map((target.pageEntries || []).map((p) => [p.key, p.name]));
  const pending = new Set(ownership.teardown.filter(counts).map((p) => p.pageId));
  const items = [];
  const kept = [];
  const errors = [];
  for (const p of present) {
    const row = byId.get(p.id.toLowerCase());
    const nameReadable = typeof row.name === 'string' && row.name.length > 0;
    const item = { id: p.id, key: p.key, name: nameReadable ? unescapePacName(row.name) : '[stored name unreadable]' };
    const receipt = ownership.created.find((r) => r.key === p.key && r.pageId === p.id.toLowerCase() && counts(r));
    // The names a receipted page may hold: what the spec calls it now (a build that updated it after a rename brought the page there) and what the receipt recorded when the build made, or adopted,
    // it. A page the build adopted but did not use - its key is bound to another page, so no update ever renamed it - keeps the name the earlier create sent, which is the receipt's: the build proved
    // it by that name and its source, told the user "teardown deletes it", and wrote this receipt for it. Comparing with the spec's current name alone kept it as "not proven" when the spec had been
    // renamed since.
    const receiptNames = new Set([specNames.get(p.key), receipt && receipt.name].filter(Boolean));
    if (!sitemapReadable) {
      kept.push({ ...item, reason: sitemapUnread });
    } else if (!nameReadable) {
      kept.push({ ...item, reason: 'stored page name is unreadable' });
      errors.push(`page ${p.id}: stored page name is unreadable`);
    } else if ((placed.has(p.id.toLowerCase()) && known.has(p.id.toLowerCase())) || pending.has(p.id.toLowerCase()) || (receipt && receiptNames.has(item.name)) || (sentNames.has(p.id.toLowerCase()) && sentNames.get(p.id.toLowerCase()).has(item.name))) {
      items.push(item);
    } else {
      kept.push({ ...item, reason: doubted.has(p.id.toLowerCase()) && !known.has(p.id.toLowerCase())
        ? `not proven to belong to this app: the workspace names it, but neither this user's own record on this machine nor the app's page manifest confirms that (the workspace may come from another machine, another person or an older version)${unreadDraft}; open the page in Power Apps, delete it there if it is this app's, and run the teardown again`
        : p.pending
        ? `a create this app started under this id was never acknowledged, but the page is named ${JSON.stringify(item.name)}, not what that create sent (${[...sentNames.get(p.id.toLowerCase())].map((n) => JSON.stringify(n)).join(', ')}) \u2014 it is not proven to be the page that create was sending; inspect this id and remove it manually only if it is yours`
        : `not proven to belong to this app: no navigation membership or corroborated local creation receipt${unreadDraft}; inspect this id and remove it manually only if it is yours` });
      // Unproven only because the saved navigation could not be read: it may be this app's page, and
      // deleting the app now would remove both the navigation that can prove it and the manifest that
      // lists it. That is unreadable proof, so the app is left intact for a re-run (runTeardown stops
      // before app deletion on a readError), as an unreadable published sitemap already is.
      if (savedNavUnread) errors.push(`page ${p.id}: cannot be proven or ruled out while the app's saved but unpublished navigation is unreadable (${membership.currentNavigation.reason})`);
    }
  }
  if (!sitemapReadable) errors.push(sitemapUnread);
  return { items, kept, candidates: [...items, ...kept, ...absent], ...(errors.length ? { readError: errors.join('; ') } : {}) };
}

// The dry run names what would stop the apply: the pages a dry run would delete are run through the same shared form scan the apply runs
// (assertPageDeletionSafe in the apply's pre-loop below), so a page a form embeds is said to be kept, with the form named, instead of
// "would delete" for a page the apply then keeps. It reads only when a page step has a page it would delete - the same +2 GETs as the
// apply (one per form layer, plus one per continuation page), none on a plan with no such page. A preview only: the apply scans again
// before it deletes anything, because a maker may change a form between the two runs.
// `scanForms(ids)` is the caller's form scan (pageDeletionReferences over its own client, through its own guard).
// Returns Map<step, { message, verdictOf(pageId) }> for each page step the apply would refuse; a step that would go ahead is absent.
async function dryRunFormBlockers(plan, pageResolutions, scanForms) {
  const blockers = new Map();
  for (const step of plan.filter((p) => p.kind === 'genpage')) {
    const prepared = pageResolutions.get(step);
    // A step the engine's preview recorded as failed (preview.js failedStep) is never scanned, whatever it threw; the command line's
    // runner records a thrown value as `{ error }`, read as before.
    const resolved = prepared && prepared.failed !== true && !prepared.error && prepared.resolved;
    if (!resolved || resolved.readError) continue;
    const ids = (Array.isArray(resolved) ? resolved : resolved.items || []).map((item) => item.id);
    if (!ids.length) continue;
    let refs;
    try {
      refs = await scanForms(ids);
    } catch (error) {
      // A form the scan cannot read leaves it unknown whether one embeds a page: the apply refuses that too, so every page is kept.
      const detail = errMsg(error);
      blockers.set(step, { message: `the forms could not all be read, so the pages would be kept: ${detail}`, verdictOf: () => `kept \u2014 the forms could not all be read: ${detail}` });
      continue;
    }
    if (refs.safe) continue;
    const embeddedIn = (id) => refs.references.get(String(id).toLowerCase()) || refs.references.get(id) || [];
    const embedded = ids.filter((id) => embeddedIn(id).length);
    const unknown = refs.unknown.slice(0, 5).map((u) => `${formText(u)}: ${u.detail}`).join('; ') + (refs.unknown.length > 5 ? `; and ${refs.unknown.length - 5} more` : '');
    const message = embedded.length
      ? `${embedded.map((id) => `page ${id} is embedded in ${embeddedIn(id).map(formText).join(', ')}`).join('; ')} \u2014 the apply would keep every page, and the app`
      : `it is not known whether a form embeds a page (${unknown}) \u2014 the apply would keep every page, and the app`;
    blockers.set(step, {
      message,
      verdictOf: (id) => (embeddedIn(id).length
        ? `kept \u2014 embedded in ${embeddedIn(id).map(formText).join(', ')}`
        : embedded.length ? 'kept \u2014 another page of this app is embedded in a form' : `kept \u2014 it is not known whether a form embeds it: ${unknown}`),
    });
  }
  return blockers;
}

// The preview's lines and errors, from the plan, the page resolutions read before it and the form blockers: one line per step, one per page
// candidate of a page step, each emitted as it is made. Synchronous, so the command line's preview answers in the turn it did.
function previewLines(plan, pageResolutions, formBlockers, emit) {
  const labels = [];
  const errors = [];
  const total = plan.length;
  plan.forEach((p, i) => {
    const prepared = pageResolutions.get(p);
    // A failed step (preview.js failedStep) says its fixed-or-own reason whatever was thrown: the flag decides, not the thrown value.
    // The command line's `{ error }` keeps its own reading, so its lines are unchanged.
    const failed = !!prepared && prepared.failed === true;
    const resolved = prepared && !failed && prepared.resolved;
    const candidates = failed
      ? prepared.candidates || []
      : (resolved && resolved.candidates) || (prepared && prepared.error && prepared.error.candidates) || [];
    const readError = failed ? prepared.reason : prepared && (prepared.error ? errMsg(prepared.error) : resolved && resolved.readError);
    if (readError) errors.push({ step: p.label, message: readError });
    const blocked = formBlockers.get(p);
    if (blocked) errors.push({ step: p.label, message: blocked.message });
    const lines = candidates.length
      ? candidates.map((item) => `${p.label}: ${item.id} ${JSON.stringify(item.name)} (${readError ? `kept \u2014 page proof unreadable: ${readError}` : item.absent ? 'not found \u2014 manifest name only' : item.reason ? `kept \u2014 ${item.reason}` : blocked ? blocked.verdictOf(item.id) : 'would delete'})`)
      : [readError ? `${p.label} (page discovery failed: ${readError})` : p.kind === 'commands' ? commandBarPreview(p.label, p.target) : p.label];
    for (const label of lines) {
      labels.push(label);
      emit({ phase: p.phase, status: 'skip', label, n: i + 1, total });
    }
  });
  return { labels, errors };
}

module.exports = { resolvePageCandidates, dryRunFormBlockers, previewLines };
