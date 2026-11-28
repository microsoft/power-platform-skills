'use strict';
// The journal record families of today's record keeping (lib/journal-node-files.js: a JSON journal, and the web-resource record
// as a journal family), each change made two ways on a workspace folder: through today's cell store (`legacy`,
// createNodeFilesJournal) and through the journal's cells over the Node records adapter (`adapter`, scripts/host/node/
// records-journal.js). Both sides run the same journal (engine/journal/journal.js) over their cells, so a difference is one of
// the cells alone. helpers/records-patterns.js merges these in, so the parity tests and the process killed in the middle of one
// (helpers/records-child.js) run them like the others. Each answers one word: 'done', 'conflict' (begin: the record is there;
// replace/release: another revision), 'busy' (the lease was not taken: contention, by today's exact reason), 'unreadable' (the record is not a plain file of its kind),
// 'uncertain', or
// `failed: <what was answered>`.
//
//   journal-begin    { family, scope, value }   journal.begin(scope, value)
//   journal-replace  { family, scope, value }   journal.read, then journal.replace(scope, its revision, value)
//   journal-release  { family, scope }          journal.read, then journal.release(scope, its revision)
// `family` is 'json' (jsonFamily(): journal.<sha256>.json) or 'web' (webResourceFamily: web-resource-unconfirmed.<sha256>.json).
const { createNodeFilesJournal, webResourceFamily, jsonFamily } = require('../../lib/journal-node-files.js');
const { createJournal } = require('../../../engine/journal/journal.js');
const { createRecordsCells } = require('../../host/node/records-journal.js');
const { because } = require('./records-reasons.js');

const FAMILIES = Object.freeze({ json: jsonFamily(), web: webResourceFamily });

// What a write's error says, as a word. Today's lease refusal: `the record <file> was not changed: its lock <lock> is held by
// another build of this workspace (<acquireLease reason>)`; the adapter's: `… was not changed: its lease is busy`.
function failure(error, contended) {
  const cause = error && error.cause;
  const code = (cause && cause.code) || (error && error.code);
  const message = String((cause && cause.message) || (error && error.message) || error);
  if (cause && cause.uncertain) return because('uncertain', code, message);
  // A record that is not a plain file of its kind: today's message names its full path, the adapter's its record name.
  if (/ is not a plain file of a record$/.test(message)) return because('unreadable', code, message);
  return contended(message) ? because('busy', code, message) : `failed: ${message}`;
}
const legacyContended = (message) => /^the record .+ was not changed: its lock .+ is held by another build of this workspace \(lease (held by pid|taken by another writer|being reclaimed|changed while|reclaimed by another)/s.test(message);
const adapterContended = (message) => /^the record .+ was not changed: its lease is busy$/.test(message);

function steps(journalOf, contended) {
  const run = async (fn) => { try { return await fn(); } catch (error) { return failure(error, contended); } };
  return {
    'journal-begin': (ctx, { family, scope, value }) => run(async () => ((await journalOf(ctx, family).begin(scope, value)).acquired ? 'done' : 'conflict')),
    'journal-replace': (ctx, { family, scope, value }) => run(async () => {
      const journal = journalOf(ctx, family);
      const current = await journal.read(scope);
      if (!current) return 'conflict';
      return (await journal.replace(scope, current.revision, value)).ok ? 'done' : 'conflict';
    }),
    'journal-release': (ctx, { family, scope }) => run(async () => {
      const journal = journalOf(ctx, family);
      const current = await journal.read(scope);
      if (!current) return 'conflict';
      return (await journal.release(scope, current.revision)).ok ? 'done' : 'conflict';
    }),
  };
}

// `legacy` patterns take (root, arg) and `adapter` ones ({ port, clock }, arg), as helpers/records-patterns.js's do.
const legacySteps = steps((root, family) => createNodeFilesJournal({ workspaceDir: root, family: FAMILIES[family] }), legacyContended);
const adapterSteps = steps(({ port }, family) => createJournal({ codec: FAMILIES[family].codec, durable: true, cells: createRecordsCells({ port, family: FAMILIES[family] }) }), adapterContended);
const legacy = legacySteps;
const adapter = adapterSteps;

module.exports = { legacy, adapter, FAMILIES };
