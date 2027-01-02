'use strict';
// The publish of the lookup columns a rebuild relabels (entity-provision.js reconcileLookupLabelsPass), and what becomes of them when it does not go through.
//
// A column's label is part of its table's definition, and a table or column definition change reaches model-driven apps only once it is published: "When you update a table or column definition,
// use the PublishXml Action before the changes you make are applied to the model-driven applications"
// (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/create-update-entity-definitions-using-web-api#update-table-definitions).
// No metadata read shows the difference: measured live, RetrieveEntity returns the new label right after the PUT even with RetrieveAsIfPublished=false, so a live check of this publish has to trace
// the request, not read the label. Nothing else in the build is sure to publish the child table. Its other table publishes follow from what the spec puts on a table - a form, view, chart or icon,
// or its enriched default views - and a downloaded spec, whose lookups the download leaves without a label precisely so that this pass repairs them, need not carry forms, views, charts or table
// icons and marks every table existing: true, whose default views the build leaves alone. So the pass publishes the tables it relabelled itself, in ONE envelope, at once - with or without
// --publish, as the reconcile paths publish what they change - and in the data-model phase, before anything publishes the app: a PublishXml naming only the app, sent after a form's label change
// and before its table's own publish, leaves the form's labels unpublished for good (measured for forms; see publishReconciledTables, run-publish-app.js), and a relabelled table is published
// first here for the same reason. The request is publishTablesXml's (engine/managed/table-publish.js), the one that publishes tables by name.
//
// A LABEL THAT IS SAVED AND NOT PUBLISHED IS FORGOTTEN: the repair knows an old label by its text, so the next run finds the new one and has nothing to do. So a label whose publish did not go
// through is given its old text again at once. Then what is saved is what is published, whatever this run comes to, and the next run repairs it from the start. In this run the repair is made once
// more before the next write of the app, or at the end of a run that writes none, where the answer proved that nothing was published; a publish that may have gone through is never sent again
// (transport/governed-answer.js). What is still not repaired then leaves the run unfinished. The app is written all the same: no label waits for a publish any more. Only where the old text could
// not be put back, one does, and the build stops before the app.
const { publishTablesXml } = require('../../managed/table-publish.js');
const { provedUnapplied, PUBLISH_RESPONSE } = require('../../transport/governed-answer.js');
const { RUN_AGAIN } = require('../../support/publication-withheld-text.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY, refusal } = require('../../transport/retry-policy.js');
const { readColumnLabels } = require('./lookup-labels.js');

const tablesOf = (labels) => [...new Set(labels.map(({ child }) => child))];
const named = (tables) => `table${tables.length > 1 ? 's' : ''} ${tables.join(', ')}`;
const columnOf = ({ child, column }) => `lookup '${child}.${column}'`;
// Whether the failed publish is known to have changed nothing: it had no client to go out with, or its answer says so.
const isRefused = (outcome) => outcome.unsent === true || provedUnapplied(outcome.thrown !== undefined ? outcome.thrown : outcome[PUBLISH_RESPONSE]);

/**
 * Publishes `allowed`, the tables of the relabelled lookups `relabelled` ([{ child, column, key, from, to }]) that the publication barrier lets through. Answers null when that is done, or when the caller keeps no repair (`keep` false): then a failure is a
 * warning that says how to show the labels. Else what is left of it: { beforeApp, settle }.
 */
async function publishRelabelled(relabelled, allowed, { sdk, client, publicationBarrier, warn, languageCode, lookupLabels, keep }) {
  const labels = relabelled.filter(({ child }) => allowed.includes(child)); // another's publish is not this one's: the managed publisher's, or withheld and reported by the barrier
  const say = (line) => { if (typeof warn === 'function') warn(line); };
  const send = async (list) => {
    const tables = publicationBarrier ? publicationBarrier.allowTables(tablesOf(list), 'lookup label repair') : tablesOf(list);
    return tables.length ? { tables, ...await publishOf(tables) } : { ok: true, tables };
  };
  // The facts a failure carries are not enumerable (table-publish.js), so they are taken by name.
  const publishOf = async (tables) => { const outcome = await publishTablesXml(client, tables); return { ok: outcome.ok, reason: outcome.reason, refused: !outcome.ok && isRefused(outcome) }; };
  const first = { tables: allowed, ...await publishOf(allowed) };
  if (first.ok) return null;
  if (!keep) {
    say(`the new lookup label(s) on ${named(first.tables)} are saved but not published (${first.reason}), so the app still shows the old ones: publish ${first.tables.length > 1 ? 'those tables' : 'that table'} in Power Apps`);
    return null;
  }

  // The label the column has now, when it has one alone, in the build's language.
  const labelNow = async ({ child, column }) => {
    const read = await readColumnLabels(client, child, [column]);
    if (read.state !== 'ok') throw refusal(read.why || 'its label could not be read');
    const labels = read.byColumn.get(column) || {};
    return Object.keys(labels).length === 1 ? labels[String(languageCode)] : undefined;
  };
  // Changes each label to its text `next`, where it still has `now`: one somebody else has changed meanwhile is theirs, and the repair is done with it. `failed` is given each that was not changed.
  const change = async (list, now, next, failed) => {
    const changed = [];
    for (const one of list) {
      try {
        if (await labelNow(one) !== one[now]) continue;
        await sdk.updateColumn(one.child, one.column, { displayName: one[next], languageCode });
        changed.push(one);
      } catch (error) { failed.push({ ...one, why: (error && error.message) || String(error) }); }
    }
    return changed;
  };
  let [old, saved] = [[], []]; // the labels that have their old text again, and those whose new one is saved and not published
  let outcome = first;
  const putBack = async (list) => { const failed = []; old = [...old, ...await change(list, 'to', 'from', failed)]; saved = failed; };
  await putBack(labels);
  let tried = !first.refused;
  say(`the new label of ${labels.map(columnOf).join(', ')} was not published (${first.reason}). ${old.length ? `The old one was put back${tried ? '' : '; this build sets and publishes the new one once more'}.` : ''}`.trim());
  const again = async () => {
    if (tried) return;
    tried = true;
    const failed = [];
    const list = [...saved, ...await change(old, 'from', 'to', failed)];
    old = failed;
    if (!list.length) return;
    outcome = await send(list);
    if (outcome.ok) saved = []; else await putBack(list);
  };
  const notPublished = (one) => `${columnOf(one)}: its new label "${one.to}" is saved and not published (${outcome.reason}), and its old one could not be put back (${one.why}). Publish table ${one.child} in Power Apps`;
  return Object.freeze({
    /** Before a write of the app: makes the repair once more, and stops the build where a label is saved that only a publish of its table shows. */
    async beforeApp() {
      await again();
      if (saved.length) throw new BuildHalt(`${saved.map(notPublished).join('; ')}, then run the same command again. The app was not written: its publish can keep labels that are saved and not published from ever being shown.`, { phase: 'app-shell', code: 'lookup-label-unpublished', recoverable: true, retry: RETRY.NEVER });
    },
    /** At the end of the run: makes the repair once more where no write of the app came after it, and leaves the run unfinished for each label that is not repaired. */
    async settle(markIncomplete) {
      await again();
      const note = (message) => markIncomplete({ phase: 'data-model', code: 'LOOKUP_LABEL_NOT_PUBLISHED', message });
      for (const one of old) {
        lookupLabels[one.key] = { label: one.from };
        note(`${columnOf(one)}: ${outcome.refused || one.why ? `its new label "${one.to}" was not published` : `whether its new label "${one.to}" was published is not confirmed`} (${one.why || outcome.reason}), so it has its old one, "${one.from}", again. ${RUN_AGAIN}.`);
      }
      for (const one of saved) note(`${notPublished(one)}.`);
    },
  });
}

module.exports = { publishRelabelled };
