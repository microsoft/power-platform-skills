'use strict';
// The tables of a run without a publish phase whose own publish was refused: each view and form of such a run publishes its table as it is saved (publication.js `one`), and nothing
// publishes the table again later. The app's publish leaves the labels saved on such a table at their old text for good, as it does in a run with --publish (run-publish-app.js
// publishReconciledTables). So the next write of the app sends these tables again first, and the build stops there when one is refused again; where no write of the app follows, the end of the
// run sends them (`settle`), and one refused again leaves it unfinished.
// They are not in owed.tables: what a halt hands the CLI to publish is what the publish phase was to pay. The same command publishes these again: a reconcile does so for a view or form it
// finds unchanged too.
//
// The tables whose new lookup label was saved and whose publish was refused (features/tables/entity-provision.js publishRelabelledTables) have a list of their own, for no view or form of the
// spec need be on them: `labels`, table -> { columns, outcome }, `outcome` publishTablesXml's last, kept for the whole command (transport/write-outcome.js unpublishedLabels). They are published by name, before the next write of the app and at the end of
// the run. The label itself stays as it was saved: an app opened afresh shows a column's label before it is published (live-verified), so to put the old one back would take the right one away.
const { failureWords } = require('../../transport/retry-policy.js');
const { RUN_AGAIN } = require('../../support/publication-withheld-text.js');
const { provedUnapplied, PUBLISH_RESPONSE } = require('../../transport/governed-answer.js');

function createRefusedTables() {
  const refused = new Map(); // table -> [type, id, names], as in owed.tables
  return {
    get size() { return refused.size; },
    tables: () => [...refused.keys()],
    target: (table) => refused.get(table),
    // What the answer to one artifact's publish makes of its table. `before`: target() as it was when that publish was sent. An accepted one ships what was saved on the table before it was sent,
    // and reconciles run beside each other, so it pays only what was already owed then.
    note(table, [type, id, name], answer, before) {
      const now = refused.get(table);
      if (answer && answer.publish && answer.publish.kind === 'failed') refused.set(table, now ? [now[0], now[1], [...new Set([...now[2], name])]] : [type, id, [name]]);
      else if (now && now === before) refused.delete(table);
    },
    // All of them were sent again, and of these targets the publish was refused: the others are paid, or withheld by the barrier, which reports them. One that stays stops a later write of the app too, where the first stop was caught.
    sentAgain(failed) { for (const [table, target] of refused) if (!failed.includes(target)) refused.delete(table); },
    async settle({ tablePublication, barrier, markIncomplete }) {
      const sent = [...refused].filter(([table]) => barrier.allow(table, 'tables refused in this run'));
      if (!sent.length) return;
      const { failed } = await tablePublication.sdk(sent.map(([, target]) => target), null, { observed: 'sdk-before-app' });
      for (const [table, target] of sent) {
        const failure = failed.find((one) => one.target === target);
        if (failure) markIncomplete({ phase: 'publish', code: 'TABLE_PUBLISH_REFUSED', message: `table ${table}: its publish was refused (${failureWords(failure.error)}), so these changes are saved and not published: ${target[2].join(', ')}. ${RUN_AGAIN}.` });
      }
    },
  };
}

// Whether the answer left open that the publish was carried out. Such a one is not sent again.
const isOpen = (outcome) => outcome.unsent !== true && !provedUnapplied(outcome.thrown !== undefined ? outcome.thrown : outcome[PUBLISH_RESPONSE]);
async function sendLabelsAgain(labels, { tablePublication, client, barrier }) {
  const tables = [...labels].filter(([table, label]) => !isOpen(label.outcome) && barrier.allow(table, 'lookup label repair')).map(([table]) => table);
  if (!tables.length) return;
  const outcome = await tablePublication.plain(client, tables, { observed: 'plain-before-app' });
  for (const table of tables) if (outcome.ok) labels.delete(table); else labels.get(table).outcome = outcome;
}

async function settleLabels(labels, { tablePublication, client, barrier, markIncomplete, spec, whole }) {
  await sendLabelsAgain(labels, { tablePublication, client, barrier });
  const builds = (table) => [...(spec.forms || []), ...(spec.views || [])].some((one) => String(one.entity).toLowerCase() === table);
  for (const [table, { columns, outcome }] of labels) {
    // The next run finds the label right and has nothing to repair. It publishes the table for a view or form of the spec; for one that is only in the app, when it is asked to publish. One that
    // makes the tables alone (`whole` false: --stage data) publishes for neither.
    const way = whole && builds(table) ? RUN_AGAIN : `Once the cause is cleared, ${whole ? 'run the same command again with --publish' : 'build the whole app with --publish, without --stage data'}, or publish table ${table} in Power Apps`;
    markIncomplete({ phase: 'data-model', code: 'LOOKUP_LABEL_NOT_PUBLISHED', message: `table ${table}: the new label of ${columns.map((column) => `lookup '${table}.${column}'`).join(', ')} is saved and may already be shown, but ${isOpen(outcome) ? 'whether the table was published is not confirmed' : 'the publish of the table was refused'} (${outcome.reason}). ${way}.` });
  }
}

module.exports = { createRefusedTables, sendLabelsAgain, settleLabels };
