'use strict';
// What a page upload (page-upload.js) says when it could not finish: what is done, what is not, and the command that finishes it. Each command is written to be
// run as it stands: it names what this run named - the app folder (--app-dir), whose workspace holds the pages lease, included - with every value one argument in
// PowerShell and in a POSIX shell (contract/cli-failure.js). Every stop before the solution step says how the page joins the solution (`notJoined`): the run
// that finishes the page adds it, and `genpage.js add-to-app` or a publish made in Maker does not.
const { commandArgOrPlaceholder } = require('../../contract/cli-failure.js');
const { GIVEN_BY, leftOut, namesOf } = require('../../state/page-content-marks.js');

// A command from its words and the values it names, [flag or '', value, placeholder] each; one that cannot be written in a command is named after it.
function commandLine(words, values, end = '') {
  const notes = [];
  const args = values.filter(([, value]) => value !== undefined && value !== null && value !== '').map(([flag, value, placeholder]) => {
    const { arg, note } = commandArgOrPlaceholder(value, placeholder);
    if (note) notes.push(note);
    return flag ? `${flag} ${arg}` : arg;
  });
  return `${[words, ...args].join(' ')}${end}${notes.length ? ` (${notes.join(' ')})` : ''}`;
}

// The commands that finish a page of the app `flags` name. A placement that is published names the code file too, whose base marker then says that the page is finished; a draft and the views alone finish none.
const placePage = (flags, pageId, end = '') => commandLine('node scripts/genpage.js add-to-app', [['--env', flags.env, '<env>'], ['--app-id', flags['app-id'], '<app-id>'],
  ['--app-dir', flags['app-dir'], '<app-dir>'], ['--page-id', pageId, '<page-id>'], ...(end ? [] : [['--code-file', flags['code-file'], '<page.tsx>']])], end);
const joinSolution = (flags, pageId, solution) => commandLine('node scripts/add-page-to-solution.js', [['', flags.env, '<env>'], ['', solution, '<solution>'], ['--page-ids', pageId, '<page-id>']]);

// Said after a way that publishes, or renames, a page in Maker, where this upload made the page and did not finish it (`placeless`): no app may have it yet, and Maker does either only from an app that
// has the page (live-verified: one of no app is found there with the filter on All). add-to-app then finds the page placed.
const fromAnApp = (flags, placeless) => (placeless ? ` Maker publishes a page only from an app that has it: open ${flags['app-id'] ? `app ${flags['app-id']}` : 'an app'} in the app designer, add the page there if it is not in it (Add page, Generative page, filter All), and publish it from there.` : '');

// How the page joins the solution (null: none left to join) after a stop before that step. `byRun`: the way given is a run of the upload, which adds the page itself.
const notInSolution = (flags, pageId, solution, byRun) => (solution ? ` The page is not in solution ${solution} yet: ${byRun ? 'the run that finishes it adds it; after any other way, ' : 'after that, '}run ${joinSolution(flags, pageId, solution)}.` : '');

/**
 * The words of one upload's stops, once its page exists.
 * @param {object} run
 *   flags, pageId; `solution` the unique name of the solution the page is to join (null: none, or one that holds every page);
 *   `draft`; `creating` this run made the page; `finishing` naming the page again completes it; `recorded` the base marker says so; `turn` it runs under a turn id;
 *   `placing` it was asked to place the page; `reads` the page reads a table, whose default view the app is given
 */
function uploadWays({ flags, pageId, solution, draft, creating, finishing, recorded, turn, placing, reads }) {
  const writtenAs = `${creating ? 'created' : 'saved'} ${draft ? 'as a draft (not published)' : 'and published'}`;
  const marker = `the base marker beside ${flags['code-file']}`;
  const again = `run the same command again with --page-id ${pageId} added and nothing else changed`;
  const nav = `app ${flags['app-id']}'s`;
  const notJoined = (byRun) => notInSolution(flags, pageId, solution, byRun);
  // What a page published in Maker still lacks in the app, as the end of a sentence: its placement, or the default views of the tables it reads.
  const inApp = placing ? `, then run ${placePage(flags, pageId)}` : reads ? `, then run ${placePage(flags, pageId, ' --views-only')} for the default views of the tables it reads` : '';

  return {
    writtenAs,
    // The page's own publish failed (`detail`); `doubt`: it may have been applied all the same (its answer lost, cut, or a gateway's), so the page is not said to be live or not, and what is
    // published is looked at first: another publish puts live whatever the draft holds by then.
    pagePublishFailed(detail, doubt) {
      const unknown = `its publish was sent and failed (${detail}), so it may have taken effect: whether the page is live is not known. Check the published page first. If it does not show this content: `;
      if (!finishing) {
        return (doubt
          ? `page ${pageId} was updated and saved, but ${unknown}run the upload again as an update (--page-id ${pageId}), which publishes it: a page that already holds the content is published, not written again.${reads ? ` If it does, what is left is to add the default views of the tables it reads to the app: ${placePage(flags, pageId, ' --views-only')}, which leaves the app's navigation as it is (publishing the app for the views) and does not publish the page again.` : ''}`
          : `page ${pageId} was updated and saved, but publishing it failed (${detail}) \u2014 the runtime still serves the previously published copy. Run the upload again as an update (--page-id ${pageId}) to publish it: a page that already holds the content is published, not written again.`) + notJoined(true);
      }
      // A page that was just created is in no app's navigation, so run as an update it would be refused for that; the marker is what lets exactly this page through.
      const way = recorded
        ? `To finish it, ${again}: ${marker} records that this upload created the page and did not finish it, so that run publishes it${placing ? ' and places it in the app' : ''} without the check of the app's navigation an ordinary update makes \u2014 for this page only \u2014 and a page that already holds the content is published, not written again.`
        : `The base marker that would let this tool finish it could not be written, so publish page ${pageId} in Maker${inApp}, or delete it (after asking the user \u2014 it is permanent: ${commandLine('node scripts/genpage.js delete', [['--env', flags.env, '<env>'], ['--page-id', pageId, '<page-id>']], ' --allow-destructive')}) and create it again.${fromAnApp(flags, true)}`;
      const live = placing ? ` If it does, only its placement is left: ${placePage(flags, pageId)}.`
        : reads ? ` If it does, what is left is to add the default views of the tables it reads to the app: ${placePage(flags, pageId, ' --views-only')}, which leaves the app's navigation as it is (publishing the app for the views) and does not publish the page again.` : '';
      return `page ${pageId} was ${creating ? 'created' : 'saved'}, but ${doubt ? `${unknown}${way}${live}` : `publishing it failed (${detail}) \u2014 it is not live yet. ${way}`}${notJoined(recorded)}`;
    },
    // The base language could not be read, so the placement was not begun. The READ failed, not the placement: this run changed nothing in the navigation, and that is all it says of it.
    // `resumed`: it completes a placement an earlier run began, which may have put the page in the app's saved navigation, or the published one, already.
    languageUnread(detail, resumed) {
      const left = resumed ? ', and did not look at what an earlier run saved or published there, so the page may already be in it' : '';
      const way = draft
        ? `Once the language can be read, ${placePage(flags, pageId, ' --draft')} places it as a draft.`
        : recorded
          ? `To finish it, ${again}, once the language can be read: the page is already published, so only its placement is made, for this page only (${marker} records that it is not done). Or run ${placePage(flags, pageId)}, which places the page, or finishes a placement that was saved, whichever is left.`
          : `Once the language can be read, ${placePage(flags, pageId)} places the page, or finishes a placement that was saved, whichever is left.`;
      return `page ${pageId} was ${writtenAs}, but its placement in ${nav} navigation is unfinished: the environment's base language, which the entry's title is written in, could not be read (${detail}); no other language is assumed in its place. This run changed nothing in the app's navigation${left}. ${way}${notJoined(!draft && recorded)}`;
    },
    // The app was published and its published navigation could not be read back, under a turn whose retry trusts that a finished answer is final.
    placementUnproven: () => `page ${pageId} was ${writtenAs}, and it is placed in ${nav} saved navigation, and the app was published, but its published navigation could not be read back to prove that the page shows in it, so the placement is not reported finished. To finish it, run the same command again with the same turn id and nothing else changed: the app's published navigation is read again, and the app is published again and checked unless it already shows the page.${notJoined(true)}`,
    // The app's publish was sent and may have taken effect (`error.code` publish-owed): each way reads what the published app holds before it publishes it again.
    appPublishOwed(error) {
      // What the published app holds could not be read, so this run changed nothing in it; the message says to run the same command again.
      if (error.outcome === 'nothing') return `page ${pageId} was ${writtenAs}, but whether app ${flags['app-id']} shows ${placing ? 'it' : 'its tables'} is not known, so the app's publish is owed: ${error.message}${notJoined(true)}`;
      const byRun = placing && finishing && (recorded || turn);
      const way = byRun
        ? `${recorded ? again : 'run the same command again with the same turn id and nothing else changed'}: it reads what the published app shows first, and publishes the app again only when the page, or a view it was given, does not show`
        : `run ${placePage(flags, pageId, placing && !error.savedViewsOnly ? '' : ' --views-only')}: it reads what the published app holds first, and publishes the app again only when ${placing && !error.savedViewsOnly ? 'the page does not show' : 'one of the views is missing'}`;
      return `page ${pageId} was ${writtenAs}${placing && !error.savedViewsOnly ? `, and it is placed in ${nav} saved navigation` : ''}, but the app's publish is owed: ${error.message} To finish it, ${way}.${notJoined(byRun)}`;
    },
    // The navigation was saved and the app's publish failed, or was not seen in what runs: the page is in the saved navigation, and "NOT added" would send the user to add it again.
    placementSaved(detail) {
      const finish = recorded && finishing
        ? ` To finish it, ${again}: the page is already published and placed, so only the app is published again and checked (${marker} records that it is not done).`
        // With no marker written, a run under the turn still finishes it: the resumed create asks the app instead.
        : turn && finishing
          ? " To finish it, run the same command again with the same turn id and nothing else changed: the app's published navigation is read, and the app is published again and checked unless it already shows the page."
          : ` To finish it, run ${placePage(flags, pageId)}.`;
      return `page ${pageId} was ${writtenAs}, and it is placed in ${nav} saved navigation, but the app's publish is not finished: ${detail}.${finish}${notJoined(finishing && (recorded || turn))}`;
    },
    notPlaced(detail) {
      const orAgain = recorded && finishing ? `, or ${again}: the page is already published, so only its placement is made, for this page only (${marker} records that it is not done)` : '';
      return `page ${pageId} was ${writtenAs}, but NOT added to ${nav} navigation: ${detail}. Add the page to the app navigation with ${placePage(flags, pageId, draft ? ' --draft' : '')}${orAgain}.${notJoined(Boolean(orAgain))}`;
    },
    // The page was written, published and placed, and only the add to its solution failed.
    solutionAddFailed: (detail, placed) => `page ${pageId} was ${writtenAs}${placed ? ` and placed in ${nav} navigation` : ''}, but it was NOT added to solution ${solution}: ${detail}. Do not create it again: add it with ${joinSolution(flags, pageId, solution)} (a page the solution already holds is accepted, so running it again changes nothing).`,
  };
}

// The page this run was to finish, or to publish again, is no longer what the run that wrote it sent (features/app/finishing-page.js changedSinceSent; `error`): nothing
// was written. The maker decides whose version stays; each way finishes the page. `replaceable`: a base marker says that the page is this upload's to finish, which
// is what lets a run that names it write over it. `error.leaveOut`: the changed fields this command could leave out and still have an edit to write (changedUnderEdits).
// A way that changes the command is never one of the same turn: a turn id names one request. Nor is it offered while the page's history does not hold the turn
// (`error.turnOpen`): an earlier send of it could land over what was sent another way, and the history would hold the edit twice (settleTurn).
// `owed`: the base marker says that an update's publish is owed. Publishing the page in Maker does not change the marker, and that somebody published the page says nothing of what this maker
// wants, so keeping the change ends with a command of its own, which makes the page as it then is the one the next upload is held to (scripts/genpage-base.js check --keep).
const oneThing = (names) => /^[^ ]*[^s]$/.test(names); // "model", "name"; not "data sources", "model and the name"
const flagsGiving = (keys = [], flags) => keys.flatMap((key) => GIVEN_BY[key]).filter((flag) => flags[flag] !== undefined);
const keepCommand = (flags, pageId) => commandLine('node scripts/genpage-base.js check --keep', [['--env', flags.env, '<env>'], ['--app-id', flags['app-id'], '<app-id>'], ['--page-id', pageId, '<page-id>'], ['--file', flags['code-file'], '<file>']]);
// What works whether the earlier runs of a turn stopped before their send or sent it and got no answer, which cannot be told apart: the page put back to a state of ours, and the
// very same command. Its send carries the ids of the earlier one, so of the two only one can land.
// `inMaker`: the page is put back there; only its name can be, for Maker saves a model with a prompt alone, which writes the code too. `way`: another way to the same command.
const settleTurn = (inMaker, way = `put the page back - ${inMaker || 'run the command of your last answered upload of the page again, with its code file as it was then, --overwrite-deployed added and --turn-id left out'} - and then run this same command again, unchanged`) => `finish the turn first. An earlier run under this turn id either stopped before it sent this edit, or sent it and got no answer; then it can still arrive. What works in both cases: ${way}. Make any other change after that, as an edit of its own.`;
// The stop over a deployed source the base marker does not vouch for, which the upload finds before anything else (page-upload.js). `same`: it is the code file's own, which says neither who
// saved it nor what else they changed. `held`: the turn has a record, so its command cannot change; whether it arrived is for the maker to see, not to be guessed from a prompt.
// `differing`: the settings this command gives and the page has otherwise, which replacing writes over beside the source; with another source, only those that are not as this maker knows them either.
// `left`: the page is one an earlier run created and did not finish. What is left of it once it is published in Maker - its placement (`placing`) and its solution - is said too. One that is not to be
// placed is kept by the upload itself: Maker publishes it only from an app's navigation, and no command but the upload would then finish it.
function changedSource({ flags, lines, same, deployedCopy, copyError, held, left, differing = [] }) {
  const file = flags['code-file'];
  const names = namesOf(differing).join(' and the '), out = leftOut(differing, flags);
  const over = differing.length ? ` That also writes the ${names} this command gives over the ${names} the page has now; with ${out} it keeps ${oneThing(names) ? 'it' : 'them'}.` : '';
  const start = `the deployed page ${flags['page-id']} ${same
    ? `is not as the base marker recorded it: it holds the very source of ${file}, saved by an earlier run of this command whose answer was lost or by someone else \u2014 refusing to update, because what else was changed with it is not known. `
    : `has changed since the base marker was recorded (${lines.added} lines added, ${lines.removed} removed versus ${file}) \u2014 refusing to update, because this upload would discard those edits. `}`
    + (deployedCopy ? `A copy of the deployed page is at ${deployedCopy}. ` : '') + (copyError ? `The deployed copy could not be written (${copyError}). ` : '');
  if (left && !left.placing) return `${start}To go on, run this command again with --overwrite-deployed added: that publishes the page and finishes it.${same ? '' : ' Take the change into your code file first to keep it; with the file as it is, it is replaced.'}${over}`;
  const finish = !left ? '' : `${flags['app-id'] ? `, then run ${placePage(flags, flags['page-id'])}` : ''}${left.solution ? `, and then ${joinSolution(flags, flags['page-id'], left.solution)}` : ''}`;
  return `${start}To keep it, review the page and publish it in Maker${finish}${same ? `, and then run ${keepCommand(flags, flags['page-id'])}, which lets your next upload start from the page as it is then${out ? `: make that one with ${out}, or it writes over what you kept` : ''}.${held ? ' That finishes the page, not the turn: do not run this command again under its turn id then, for it could write over what you kept.' : ''}` : '.'}${fromAnApp(flags, left)} To replace ${held
    ? `it, look at the page's history first (in Maker, or in the prompt.txt that genpage.js download writes). If it holds this edit, run this command again with --overwrite-deployed added and --turn-id left out.${over} If it does not, ${settleTurn()}`
    : `the deployed page deliberately, or once you have merged its change into your code file, run this command again with --overwrite-deployed added.${over}`}`
    + (same ? ' A compiled output that someone replaced under this same source can stay as it is: uploading this file as it is does not make it again, an upload with a change in it does.' : '');
}
// The stop of a create under its turn over a page whose history holds that turn and whose code is another now (`codeChanged`): it is this create's page, and someone changed it. Written over with what the
// command gives, it is what the turn sent, and the turn goes on; with their code taken in, the command is another request, which has no turn yet. `open`: no base marker lets a run name the
// page, or it is a draft, so only another turn goes on.
function changedCreate(message, { flags, pageId, deployedCopy, differing, placing, draft, open }) {
  const proved = `${message} Its history holds this turn, so this upload made it and someone changed its code since.${deployedCopy ? ` A copy of the page's code is at ${deployedCopy}.` : ''}`;
  if (open) return proved + (draft ? ` To keep that code, review it${placing ? `, then run ${placePage(flags, pageId, ' --draft')}` : `: page ${pageId} stays saved as a draft`}.` : '') + anotherTurn;
  const again = `run this same command again with ${flags['page-id'] ? '' : `--page-id ${pageId} and `}--overwrite-deployed added and --turn-id left out`;
  const names = namesOf(differing).join(' and the ');
  return `${proved} To go on, ${again}. With your code file as it is, that replaces their code, and this command, unchanged and under its turn id, then finishes the turn. With their code taken into your file first, it keeps that code and finishes the page; the turn, which is bound to the code you gave before, stays open: do not run it again.`
    + (differing.length ? ` The page has another ${names} too: with ${leftOut(differing, flags)} as well, it keeps ${oneThing(names) ? 'it' : 'them'}.` : '');
}
const anotherTurn = ' This turn cannot go on while the page is so. A run with a new turn id makes a page of its own.';
// The stop of an ordinary update over a setting that is not as this maker last gave or downloaded it (the base marker's `settings`); nothing was written, and the turn, if there is one, is
// not bound. `error`: `differing`, the settings as a message names them, and `conflicts`, their keys; `leaveOut`, those keys when something else is left to write without them; `turnOpen`, an
// earlier send of the turn may still arrive. genpage-base.js check alone is no way on: it compares the source, which did not change.
function changedSettings(error, { flags, pageId, draft }) {
  const names = error.differing.join(' and the ');
  const [was, its] = oneThing(names) ? ['is', 'it'] : ['are', 'them'];
  const start = `page ${pageId} was changed since this file was last uploaded or its page downloaded: its ${names} ${was} not what was given or downloaded then. Nothing was written.${error.differing.includes('model') ? ' A prompt in Maker writes a model of its own to the page, also when nobody picked one, so the model need not be anyone\'s choice.' : ''}`;
  // Not by a value put back: what is known may be a value no page holds, or one that was downloaded, which no upload of this maker gave.
  if (error.turnOpen) return `${start} To go on, ${settleTurn(null, `run ${keepCommand(flags, pageId)}, which takes the page as it is now, and then run this same command again, unchanged: it writes what it gives over what is there`)}`;
  const leaveOut = flagsGiving(error.leaveOut, flags).map((flag) => `--${flag}`).join(' and ');
  return start + (leaveOut
    ? ` To keep ${its}, run this same command again without ${leaveOut}: the page is ${draft ? 'saved' : 'saved and published'} with the ${names} it has now and the rest of your edit.`
    : ` To keep ${its}, do nothing: the page has everything else this command gives.${draft ? '' : ' If the page still shows as it was, review it and publish it in Maker.'}`)
    + ` To take the page as it is now as the one your uploads start from, run ${keepCommand(flags, pageId)}; an upload after that, with ${leftOut(error.conflicts, flags)}, keeps ${its}, and one that gives a value writes it.`
    + ` To replace ${its}, run this same command again with --overwrite-deployed added.`;
}
// `error.renamed`: a create found its page under another name alone. A run that names the page cannot always write over it (a draft's publishes nothing, and another page's base marker is not
// replaced), but with the name put back the create itself goes on. A draft is kept by placing it as one.
function changedPageWays(error, { flags, pageId, solution, placing, replaceable, owed, draft, placeless }) {
  const added = [flags['page-id'] ? '' : `--page-id ${pageId}`, '--overwrite-deployed'].filter(Boolean).join(' and ');
  const newTurn = flags['turn-id'] ? ' and --turn-id left out' : '';
  const leaveOut = flagsGiving(error.leaveOut, flags);
  const out = leftOut(error.conflicts || [], flags);
  const keep = owed ? `, and then run ${keepCommand(flags, pageId)}, which lets your next upload start from the page as it is then${out ? `: make that one with ${out}, or it writes over what you kept` : ''}` : '';
  // Once the change is kept, the command finishes its turn only when it has nothing to write (`error.idle`, for a page that is then live as it is saved), or when add-to-app recorded the page as finished with that change: with an edit it writes over what was kept, and one the page's history holds stops again (`applied`).
  const turn = !flags['turn-id'] ? '' : (error.idle || (error.nothingToWrite && (placing || placeless))) && !error.turnOpen ? ' After that, this command, run again under its turn id, finishes the turn.' : !owed || error.applied ? ' That finishes the page, not the turn: this command, run again under its turn id, still stops here.'
    : error.edits || error.turnOpen ? ' That finishes the page, not the turn: do not run this command again under its turn id then, for it could write over what you kept.'
      : ' After that, this command, run again under its turn id, finishes the turn.';
  const views = flags['app-id'] && error.readsTables ? `, then run ${placePage(flags, pageId, ' --views-only')} for the default views of the tables it reads` : '';
  // One that is not to be placed: the upload keeps the change itself and finishes the page, but for a compiled output, which it would make again. That one is published in Maker, and the app that has it finishes it.
  if (placeless && !placing && !draft && replaceable && !error.turnOpen && error.conflicts.length && !error.conflicts.includes('source') && (!error.conflicts.includes('runtime') || error.conflicts.includes('dataSources'))) {
    const given = flagsGiving(error.conflicts, flags).map((flag) => `--${flag}`);
    const keeps = `run this same command again with ${added} added${given.length || newTurn ? ` and ${[...given, ...(newTurn ? ['--turn-id'] : [])].join(' and ')} left out` : ''}`;
    return `${error.message} To keep that change, ${keeps}: that publishes the page with the ${error.differing.join(' and the ')} it has now, and finishes it.${!newTurn ? '' : error.nothingToWrite ? ' After that, this command, run again under its turn id, finishes the turn.' : ' It does not finish the turn: this command, run again under its turn id, still stops here.'}${given.length ? ` To replace it with what this command gives, leave ${given.join(' and ')} in.` : ''}`;
  }
  const without = [...leaveOut, ...(flags['turn-id'] ? ['turn-id'] : [])].map((flag) => `--${flag}`).join(' and ');
  const settable = (error.putBack || error.first) && error.differing.every((name) => name === 'name');
  const settle = settleTurn(settable && `in Maker${placeless ? ', from an app that has the page,' : ','} set the name to what ${error.putBack ? 'this command' : 'your last answered upload of the page'} gives, and save it`);
  const drafted = draft && error.renamed;
  const live = drafted ? `review it${placing ? `, then run ${placePage(flags, pageId, ' --draft')}` : `: page ${pageId} stays saved as a draft`}` : `review it and publish page ${pageId} in Maker${placing ? `, then run ${placePage(flags, pageId)}` : placeless ? `, then run ${placePage({ ...flags, 'app-id': flags['app-id'] || '<app-id>' }, pageId)}` : views}`;
  return `${error.message} To keep ${error.differing.length ? 'that change' : 'what it holds'}, ${live}${solution ? `, and then ${joinSolution(flags, pageId, solution)}` : ''}${keep}.${drafted ? '' : fromAnApp(flags, placeless)}${turn}`
    + (error.turnOpen ? ` To replace it, ${settle}` : replaceable ? ` To replace it with what this command gives, run this same command again with ${added} added${newTurn} (what the command leaves out stays as the page has it).`
      : error.renamed ? ` To put the name back, set it in Maker to the one this command gives, save it, and run this same command again, unchanged. Maker shows the name only in an app that has the page: if none has it, add it there first, and give its entry that title too.` : '')
    + (leaveOut.length && !error.turnOpen ? ` To keep it and still save the rest of this command's edit, review it and run this same command again without ${without}: the page is then ${draft ? 'saved' : 'published'} with the ${error.differing.join(' and the ')} it has now${draft ? ', and the upload that publishes it stops over that once more, for you to keep or to replace' : ''}.` : '');
}

// The page's published copy could not be read (cannotTell): the message says to run the same command again, which also joins the page to its solution.
const publishedUnread = (error, { flags, pageId, solution }) => `${error.message}${notInSolution(flags, pageId, solution, true)}`;

// The write got no answer, and the marker that tells the next run it was this maker's could not be written (`error`).
const notOnRecord = (error, flags, pageId) => ` The base marker beside ${flags['code-file']} could not record this write either (${(error && error.message) || error}), so the next run cannot tell it from someone else's change. Before you run it again, open page ${pageId} in Maker and look at its code and its settings: if they are what this command gave, the write arrived, and a stop with deployed-changed is over your own change.`;

// What the upload says of a write that failed (`e`), by what the backend knows of it. `leaveUnfinished()`: the base marker that lets a run name the page is there, or was made now.
function failedWrite(e, { updating, turnId, unrecorded, given, leaveUnfinished, ...said }) {
  if (e && e.codeChanged) return changedCreate(e.message, { ...said, differing: given, open: said.draft || !leaveUnfinished() });
  if (e && (e.code === 'deployed-changed' || e.renamed) && Array.isArray(e.differing)) return e.ordinary ? changedSettings(e, said) : changedPageWays(e, { ...said, replaceable: updating || !(said.draft && e.renamed) && leaveUnfinished() });
  if (e && e.code === 'publish-owed' && e.outcome === 'nothing') return publishedUnread(e, said);
  return (e && e.message ? e.message : String(e)) + (turnId && e && e.code === 'GENPAGE_CREATE_DIVERGED' ? anotherTurn : '') + unrecorded;
}

// Said by an upload that had nothing to compile, over a compiled output its maker's last upload did not leave. Most often that is the same code compiled elsewhere, with nobody's work in it, so nothing stops.
const outputKept = (pageId, flags) => `page ${pageId} does not hold the compiled output your last upload left: its code was compiled again (in Maker, by a build or by another tool), or someone replaced the output. It was left as it is. To have the page compiled from its code again, run this same command again with --overwrite-deployed added${flags['turn-id'] ? ' and --turn-id left out' : ''}.`;

module.exports = { uploadWays, outputKept, changedSource, failedWrite, notOnRecord, placePage, joinSolution };
