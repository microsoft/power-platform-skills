'use strict';
// The tables of a run without a publish phase whose own publish was refused: each view and form of such a run publishes its table as it is saved (publication.js `one`), and nothing
// publishes the table again later. The app's publish leaves the labels saved on such a table at their old text for good, as it does in a run with --publish (run-publish-app.js
// publishReconciledTables). So the next write of the app sends these tables again first, and the build stops there when one is refused again; where no write of the app follows, the end of the
// run sends them (`settle`), and one refused again leaves it unfinished.
// They are not in owed.tables: what a halt hands the CLI to publish is what the publish phase was to pay. The same command publishes these again: a reconcile does so for a view or form it
// finds unchanged too.
const { failureWords } = require('../../transport/retry-policy.js');
const { notReadyOf } = require('../../transport/write-outcome.js');
const { RUN_AGAIN } = require('../../support/publication-withheld-text.js');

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
        if (failure) markIncomplete({ phase: 'publish', code: 'TABLE_PUBLISH_REFUSED', message: `table ${table}: its publish was refused (${(notReadyOf(failure.error) || failureWords(failure.error)).replace(/\.$/, '')}), so these changes are saved and not published: ${target[2].join(', ')}. ${RUN_AGAIN}.` });
      }
    },
  };
}

module.exports = { createRefusedTables };
