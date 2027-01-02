'use strict';
// The first phase of the page upload (engine/features/pages/page-upload.js): every check of the command line's flags and files, and what
// the run is - a create, an update, a create its turn resumes, or the completion of a page an earlier run left unfinished - before the
// environment is asked anything. Over the `files` port of engine/contract/page-upload-ports.js only: nothing here reaches the environment.
const { takePorts } = require('../../support/required-ports.js');
const { PAGE_UPLOAD_PORTS } = require('../../contract/page-upload-ports.js');
const { sourceText, suppliedButBlank } = require('./content.js');
const { normalizeTurnId } = require('./page-turn-intent.js');
const { griffelStyleProblems, describeGriffelRefusal } = require('./griffel-styles.js');
const { commandArgOrPlaceholder } = require('../../contract/cli-failure.js');

const KNOWN = ['env', 'app-id', 'code-file', 'compiled-code-file', 'page-id', 'name', 'name-file',
  'data-sources', 'clear-data-sources', 'prompt', 'prompt-file', 'agent-message', 'agent-message-file',
  'model', 'connectors', 'actions', 'add-to-sitemap', 'overwrite-deployed', 'solution', 'app-dir', 'draft', 'turn-id'];
// Bare switches; every other flag carries a value.
const SWITCHES = ['add-to-sitemap', 'clear-data-sources', 'overwrite-deployed', 'draft'];
const NEED_VALUE = KNOWN.filter((f) => !SWITCHES.includes(f));

const USAGE = 'Usage: node scripts/genpage-upload.js --env <orgUrl> --code-file <path> '
  + '--prompt-file <path> --agent-message-file <path> [--app-id <guid>] [--page-id <guid>] [--name-file <path> | --name <text>] '
  + '[--data-sources <csv>] [--clear-data-sources] [--model <id>] '
  + '[--connectors <path>] [--actions <path>] [--add-to-sitemap] [--overwrite-deployed] [--solution <unique name>] [--app-dir <folder>] [--draft] [--turn-id <guid>]'
  + ' (--app-id is required with --page-id and with --add-to-sitemap; --page-id alone finishes a page this tool created and did not finish;'
  + ' --turn-id needs --app-dir: the turn record of a retried upload lives in that app folder)';

// Resolve one text input that may arrive inline or by file. Returns { ok, value } or { ok:false,
// error }. Supplying BOTH is rejected rather than silently preferring one: the two would be
// different text, and quietly picking either means deploying a prompt the caller did not intend.
// `files` is { resolve, linkProblem, readText } (engine/contract/page-upload-ports.js).
function textInput(flags, inlineFlag, fileFlag, files) {
  const inline = flags[inlineFlag];
  const file = flags[fileFlag];
  const hasInline = typeof inline === 'string' && inline !== '';
  const hasFile = typeof file === 'string' && file !== '';
  if (hasInline && hasFile) {
    return { ok: false, error: `pass only one of --${inlineFlag} or --${fileFlag}, not both` };
  }
  if (hasFile) {
    // utf8, and NOT trimmed: a downloaded prompt is a multi-line conversation transcript whose
    // blank lines - and whose final newline - are part of the text.
    //
    // A LEADING UTF-8 BOM is stripped. MEASURED against a live deployment: `pac model genpage
    // download` (what an earlier release used) wrote the recovered `prompt.txt` starting `ef bb bf`,
    // and the documented edit flow re-feeds exactly that file through `--prompt-file`, so a folder
    // downloaded then still carries it. Node's 'utf8' decode keeps the BOM as U+FEFF, so the prompt
    // handed to the deploy would begin with an invisible character - silently altering the first
    // character of a prompt the user approved. Only the LEADING one is removed:
    // a U+FEFF anywhere else is content, not an encoding marker.
    // The bytes are otherwise passed through UNCHANGED - no trailing-newline normalization. This
    // transport exists precisely so an arbitrary prompt survives verbatim, and the direct
    // /app-builder wrapper path preserves a final newline, so stripping one here made the same text
    // deploy differently depending on which path carried it. A prompt that legitimately ends with a
    // newline (a downloaded transcript, a heredoc) keeps it.
    const linked = files.linkProblem(files.resolve(file));
    if (linked) return { ok: false, error: `--${fileFlag} ${linked}` };
    try {
      return {
        ok: true,
        value: String(files.readText(files.resolve(file))).replace(/^\uFEFF/, ''),
      };
    } catch (e) {
      return { ok: false, error: `--${fileFlag} could not be read: ${e.message}` };
    }
  }
  return { ok: true, value: hasInline ? inline : undefined };
}

// What a file holding a JSON array of bindings (--connectors / --actions) says, or why it cannot be used. The array goes to the
// page's config.json as it is: the SDK neither validates nor resolves a binding.
function readBindings(flag, file, files) {
  let parsed;
  try {
    // A BOM is not part of the JSON; an editor on Windows adds one.
    parsed = JSON.parse(String(files.readText(files.resolve(file))).replace(/^\uFEFF/, ''));
  } catch (e) {
    return { ok: false, error: `--${flag} could not be read as JSON: ${(e && e.message) || e}` };
  }
  if (!Array.isArray(parsed)) return { ok: false, error: `--${flag} must hold a JSON array (the bindings the page uses), not ${parsed === null ? 'null' : typeof parsed}` };
  return { ok: true, value: parsed };
}

// The base marker of the page this upload is COMPLETING, or null. Only an update that names a page can be one, and only a marker that says `unfinished` for exactly that
// page counts: another page's marker, a finished page's, none, or one that cannot be read is "not completing", and the ordinary rules apply, whatever they say.
// `strict` (a run that resumes a create under a turn) lets a read that THROWS reach the caller instead: see `prepareUpload`.
function completionMarker(flags, base, { strict = false } = {}) {
  if (!flags['page-id'] || typeof flags['code-file'] !== 'string' || !flags['code-file']) return null;
  let marker;
  try { marker = base.readMarker(flags['code-file']); } catch (e) { if (strict) throw e; return null; }
  return marker && marker.unfinished && marker.pageId === String(flags['page-id']).toLowerCase() ? marker : null;
}

// A turn's state that cannot be read (its id, its record): nothing was sent, and the answer keeps the turn and the store's code.
const turnStateRefusal = (e, turnId) => ({ error: (e && e.message) || String(e), outcome: 'nothing', ...(e && typeof e.code === 'string' ? { code: e.code } : {}), ...(turnId ? { turnId } : {}) });

// What a run IS: an update, a create, a create its turn resumes, or the completion of a page an earlier run created and left unfinished. It is read from the turn's
// record (host/page-turn-store.js) and the base marker beside --code-file. `prepareUpload` reads it before anything is sent, so a command that cannot run is refused before the
// service is asked anything, and a run under a turn reads it AGAIN once it holds the app's pages lease (see `runUpload`): another run of the same turn may bind it, and
// leave its page unfinished, while this one waits for that lease. Answers `{ refusal }` (a payload, nothing sent) or `{ resumesCreate, updating, completing }`.
async function classifyRun({ flags, base, turnId }) {
  // The record is read FIRST, because it says what this run is: an upload whose create answered with a page id and did not finish is told to run again with
  // --page-id added, and under a turn that run is still the CREATE its record names - dispatched as an update it would be refused (a page create is not a page update).
  let turnRecord = null;
  if (turnId) {
    try {
      turnRecord = await base.readTurnRecord(flags['app-dir'], turnId);
    } catch (e) {
      return { refusal: turnStateRefusal(e, turnId) };
    }
  }
  // `updating` is what `flags['page-id']` meant before turns: without --turn-id the two are the same.
  const resumesCreate = !!(turnRecord && /create$/.test(turnRecord.operation));
  const updating = !!flags['page-id'] && !resumesCreate;
  // An upload that CREATED a page and did not finish it - the publish failed, or the placement it was asked for did - leaves a base marker that says so
  // (host/genpage-base.js `unfinished`). Naming that page again with --page-id COMPLETES it: it is published and, with --add-to-sitemap, placed, without the proof an
  // ordinary update makes that the page is in the app's navigation - an unfinished page is not in it yet, so that proof could never be made. The marker is for one
  // page, so this is for that page alone; for any other the rules below apply as they always did.
  // Under a turn, a run that resumes the create its record names completes THAT page whether or not --page-id is given: the same command run again as it was is the
  // documented retry. The record only says which page; that this upload created the page and has not finished it is still what the base marker beside --code-file says,
  // as for --page-id - the record grants nothing on its own (no ownership, no overwrite), and without a marker for that page nothing is being completed.
  const resumedPageId = resumesCreate && !flags['page-id'] ? turnRecord.pageId : undefined;
  // A marker that is missing, malformed or for another page is "not completing" here too, and the placement then asks the app itself (`provingPlacement`, in deploy) -
  // no marker is ever read as proof that a placement is finished. A marker store that THROWS (a host's own store; host/genpage-base.js answers null for every failure)
  // refuses a resumed create before anything is sent: this run could not record what it leaves unfinished either, so it is the turn's state that is unavailable, with
  // the same code and remedy as a turn store that cannot be read.
  try {
    const completing = completionMarker(resumedPageId ? { ...flags, 'page-id': resumedPageId } : flags, base, { strict: resumesCreate });
    return { resumesCreate, updating, completing, turnHeld: Boolean(turnRecord) };
  } catch (e) {
    return {
      refusal: {
        error: `the base marker beside ${flags['code-file']}, which records whether the create of page ${flags['page-id'] || resumedPageId} under turn ${turnId} was finished, could not be read (${(e && e.message) || e}). Nothing was changed by this attempt. Do not run it without its turn id or under a new one; make the marker readable again and run the same command again.`,
        outcome: 'nothing', code: 'GENPAGE_TURN_STATE_UNAVAILABLE', turnId,
      },
    };
  }
}

// The refusals that follow from what a run IS (classifyRun), not from its flags alone; each answers its words, or null. `prepareUpload` checks each where it always has, and a
// run under a turn checks them all again, in this order, once it holds the app's pages lease - what the run is may have changed while it waited for it.
const KIND_REFUSALS = {
  // A create needs no app - a page is a row of its own, placed by whatever app names it - but an update must prove the page is in the app
  // it names, and a placement is an edit of that app: both need the app's id. A page that was created with no app and is being completed needs none either.
  updateWithoutApp: ({ flags, updating, completing }) => (updating && (typeof flags['app-id'] !== 'string' || !flags['app-id']) && !(completing && !completing.appId)
    ? `--app-id is required with --page-id: an update must name the app the page is placed in\n${USAGE}` : null),
  // A page created with no app is completed into an app only by placing it there: an app named without a placement would attach the page's tables to an app
  // that does not hold the page, which is what an ordinary update proves it does not do.
  completionWithoutPlacement: ({ flags, completing, addToSitemap }) => (completing && !completing.appId && typeof flags['app-id'] === 'string' && flags['app-id'] && !addToSitemap
    ? `page ${flags['page-id'] || completing.pageId} was created with no app, so completing it into app ${flags['app-id']} needs --add-to-sitemap: the page is placed in that app, not merely attached to it. Pass --add-to-sitemap, or drop --app-id to only publish the page\n${USAGE}` : null),
  // A page whose create was asked to place it is not finished until it is placed. The marker keeps that, and the run that completes it has to ask for it again - it is
  // the one thing in the command that the marker cannot stand in for, and a run that left it out would clear the page's unfinished state with the placement undone,
  // leaving a page no later update could prove is in the app.
  placementLeftOut: ({ flags, completing, addToSitemap }) => (completing && completing.unfinished === 'place' && !addToSitemap
    ? `page ${flags['page-id'] || completing.pageId} was created to be placed in app ${completing.appId || flags['app-id']}, and it is not finished until it is placed: run the same command again with --page-id ${flags['page-id'] || completing.pageId} added and --add-to-sitemap kept\n${USAGE}` : null),
  // Completing a page this tool created and did not finish IS publishing it (and placing it, when that is what is left), and a draft publishes nothing: it would
  // clear the marker that says the page is unfinished and leave the page unpublished, with nothing left to say so.
  draftCompletion: ({ flags, completing, draft }) => (draft && completing
    ? `page ${flags['page-id'] || completing.pageId} was created by this tool and is not finished: completing it publishes it${completing.unfinished === 'place' ? ' and places it in the app' : ''}, and a draft publishes nothing. Nothing was changed. Run the same command again with --page-id ${flags['page-id'] || completing.pageId} kept and drop --draft to finish it\n${USAGE}` : null),
  // REFUSED, not silently dropped. An update cannot add a sitemap entry, and one that quietly discards
  // the flag leaves the caller believing a placement happened. (Completing a page this tool created and did not finish is the one update that places it.)
  placementOnUpdate: ({ updating, completing, addToSitemap }) => (addToSitemap && updating && !completing
    ? '--add-to-sitemap cannot be combined with --page-id: an update cannot add a sitemap '
      + 'entry, and the page it names is already placed. Drop one of the two.' : null),
};

const refuse = (payload) => ({ refused: payload });

// Every check before the environment is asked anything (see the header). `flags` are the command line's, as host/dataverse-auth.js parseArgs
// reads them (a switch is `true`, `--switch=<value>` its string). Answers { refused: payload } or { prepared }.
// It is three steps, and the command line runs them itself (beginUpload, then `await classifyRun`, then finishUpload): a refusal of the
// first step is printed before its main() returns, and a later one one turn of the microtask queue after it, as they always were - a
// caller that swaps the process's output streams once main() has returned sees each refusal on the streams it always went to.
async function prepareUpload(flags, ports) {
  const begun = beginUpload(flags, ports);
  if (begun.refused) return begun;
  return finishUpload(flags, begun, await classifyRun({ flags, base: begun.files, turnId: begun.turnId }));
}

// The checks before what the run is can be read: the ports, the two required flags and the turn id; the base-marker store is then opened.
// Answers { refused } or { files, turnId } (the files port as taken).
function beginUpload(flags, ports) {
  const { files } = takePorts('page upload', ports, PAGE_UPLOAD_PORTS.prepare);
  for (const required of ['env', 'code-file']) {
    if (typeof flags[required] !== 'string' || !flags[required]) {
      return refuse({ error: `--${required} is required\n${USAGE}` });
    }
  }
  // A caller-held page turn id (host/genpage-sdk.js, "A turn id the CALLER holds"): one id per complete intended upload, kept before the first send and given again, with
  // the same files and flags, when that upload is retried; its record lives in the app folder's turn store (host/page-turn-store.js), and it says what this run is
  // (classifyRun). Without --turn-id nothing here runs.
  // `--app-dir` alone is the folder of the app's pages lease (see the header), and it needs no turn; a turn id needs it, because the turn's record lives there.
  let turnId;
  if (flags['turn-id'] !== undefined) {
    if (typeof flags['turn-id'] !== 'string' || typeof flags['app-dir'] !== 'string' || !flags['app-dir'].trim()) {
      return refuse({ error: `--turn-id and --app-dir go together: the turn's record lives in that app folder's turn store, so --turn-id needs --app-dir\n${USAGE}` });
    }
    try {
      turnId = normalizeTurnId(flags['turn-id']);
    } catch (e) {
      return refuse(turnStateRefusal(e, turnId));
    }
  }
  // The base-marker store is fixed here, where the command line has always chosen it (a test's own store, or host/genpage-base.js); its
  // members are the `files` port's (engine/contract/page-upload-ports.js), so classifyRun's `base` is that port.
  files.openMarker();
  return { files, turnId };
}

// The checks once what the run is has been read (`kind`, classifyRun's answer). Answers { refused } or { prepared }.
function finishUpload(flags, { files, turnId }, kind) {
  if (kind.refusal) return refuse(kind.refusal);
  const { resumesCreate, updating, completing } = kind;
  let refused = KIND_REFUSALS.updateWithoutApp({ flags, updating, completing });
  if (refused) return refuse({ error: refused });
  const addToSitemap = flags['add-to-sitemap'] === true || flags['add-to-sitemap'] === 'true';
  if (addToSitemap && (typeof flags['app-id'] !== 'string' || !flags['app-id'])) {
    return refuse({ error: `--add-to-sitemap needs --app-id: the page is added to that app's navigation. Pass --app-id, or drop --add-to-sitemap to create the page with no app\n${USAGE}` });
  }
  refused = KIND_REFUSALS.completionWithoutPlacement({ flags, completing, addToSitemap }) || KIND_REFUSALS.placementLeftOut({ flags, completing, addToSitemap });
  if (refused) return refuse({ error: refused });
  // `--draft` is a switch, but `--draft=<value>` reaches here as the STRING value (parseArgs), as the other switches do. Only "true" and "false" are read as a yes or
  // a no; anything else is refused, so a typo neither publishes a page that was meant to stay a draft nor holds back one that was meant to go live.
  if (flags.draft !== undefined && flags.draft !== true && flags.draft !== 'true' && flags.draft !== 'false') {
    return refuse({ error: `--draft takes no value (got ${JSON.stringify(flags.draft)}): pass --draft to save the page without publishing it, or leave it out\n${USAGE}` });
  }
  const draft = flags.draft === true || flags.draft === 'true';
  refused = KIND_REFUSALS.draftCompletion({ flags, completing, draft });
  if (refused) return refuse({ error: refused });
  // Refused, not passed on. The page is compiled from the TypeScript in --code-file, which is what the Griffel check below reads; JavaScript
  // compiled elsewhere would be deployed in its place, and compiled output names makeStyles in ways the check does not read as Griffel's
  // (`(0, x.makeStyles)(...)` after a require), with nothing to tie the file to the source that was checked - so a page could ship a shorthand
  // Griffel drops with no check at all. No flow of this plugin sends it.
  if (flags['compiled-code-file'] !== undefined) {
    return refuse({
      error: '--compiled-code-file is not accepted: the Griffel check reads the TypeScript in --code-file, and JavaScript compiled '
        + 'elsewhere would be deployed without it. Leave it out \u2014 the page is compiled from the --code-file it is given.',
    });
  }

  const prompt = textInput(flags, 'prompt', 'prompt-file', files);
  if (!prompt.ok) return refuse({ error: prompt.error });
  const agentMessage = textInput(flags, 'agent-message', 'agent-message-file', files);
  if (!agentMessage.ok) return refuse({ error: agentMessage.error });
  // The page's display name travels by file too. It is the maker's text as well, and the skill substituted it
  // into `--name "<name>"`: PowerShell expanded `$(...)` in it before this script ran - a name could run a
  // command - and `Revenue $100` arrived as `Revenue `. By file it is never command text, and keeps every
  // character. Its trailing line break, which an editor adds, is not part of the name.
  const pageName = textInput(flags, 'name', 'name-file', files);
  if (!pageName.ok) return refuse({ error: pageName.error });
  if (typeof flags['name-file'] === 'string' && pageName.value !== undefined) pageName.value = pageName.value.replace(/(?:\r?\n)+$/, '');

  // An EMPTY prompt or agent-message is refused rather than defaulted. The page backend substitutes
  // `Generative page <name>` for a blank prompt and `Authored by app-builder` for a blank agent
  // message, which is reasonable when nothing was supplied at all - but a caller who passed
  // `--prompt-file` / `--agent-message-file` asked for THAT text, and silently deploying generated
  // provenance instead is the failure this path exists to prevent. A file holding only whitespace,
  // only a newline, or only a BOM is the realistic way this happens.
  for (const [label, inlineFlag, fileFlag, resolved] of [
    ['prompt', 'prompt', 'prompt-file', prompt],
    ['agent message', 'agent-message', 'agent-message-file', agentMessage],
    ['page name', 'name', 'name-file', pageName],
  ]) {
    const given = typeof flags[inlineFlag] === 'string' || typeof flags[fileFlag] === 'string';
    if (given && suppliedButBlank(resolved.value === undefined ? '' : resolved.value)) {
      return refuse({
        error: `the ${label} resolved to empty \u2014 refusing to deploy generated text in place of the `
          + `${label} you supplied. Check the file is not blank, newline-only, or BOM-only.`,
      });
    }
  }

  // Same normalization as the switch above, and for the same reason: `parseArgs` yields the STRING
  // "false" for `--clear-data-sources=false`, which is truthy. Testing the raw flag would have read
  // an explicit refusal to clear as permission to clear - unbinding the page the guard protects.
  const clearDataSources = flags['clear-data-sources'] === true || flags['clear-data-sources'] === 'true';
  // Same normalization as the switches above: `parseArgs` yields the STRING "false" for
  // `--overwrite-deployed=false`, which is truthy. An explicit refusal must not authorize an overwrite.
  const overwriteDeployed = flags['overwrite-deployed'] === true || flags['overwrite-deployed'] === 'true';
  // A contradiction, not a precedence question: one says "remove every binding", the other names the
  // bindings to keep. Silently preferring either is a guess about intent on a destructive operation.
  if (clearDataSources && flags['data-sources']) {
    return refuse({
      error: '--clear-data-sources cannot be combined with --data-sources: one unbinds the page and '
        + 'the other sets its bindings. Drop whichever you did not mean.',
    });
  }
  refused = KIND_REFUSALS.placementOnUpdate({ updating, completing, addToSitemap });
  if (refused) return refuse({ error: refused });

  // The two binding files are read here, as the page's `connectorBindings` / `actionBindings` (bare JSON arrays), and checked first for the
  // same reason as the text files (notPlainFile). An omitted flag leaves a page's bindings as they are; `[]` clears them.
  const bindings = {};
  for (const [flag, key] of [['connectors', 'connectorBindings'], ['actions', 'actionBindings']]) {
    if (typeof flags[flag] !== 'string' || !flags[flag]) continue;
    const linked = files.linkProblem(files.resolve(flags[flag]));
    if (linked) return refuse({ error: `--${flag} ${linked}` });
    const read = readBindings(flag, flags[flag], files);
    if (!read.ok) return refuse({ error: read.error });
    bindings[key] = read.value;
  }

  // The page is read ONCE, here, and everything after is decided on these bytes: the Griffel check below, an update's comparison with the deployed page, the base marker's hash,
  // and what is written to the page. An update reads the deployed page before it writes - seconds in which the file can be saved again - and reading the file again then would
  // deploy bytes nothing here checked. A file that cannot be read is refused: there is nothing to check, or to send. The text is the bytes as they are, bar one leading BOM
  // (the maker stores none) - and bytes that are not UTF-8 are refused, since the page is stored as UTF-8 text and a decode that replaced a byte would send a page nobody checked.
  let checkedText;
  try {
    checkedText = sourceText(files.readBytes(flags['code-file']));
  } catch (e) {
    return refuse({ error: `--code-file ${e && e.code === 'GENPAGE_SOURCE_NOT_UTF8' ? 'is not usable: ' : 'could not be read: '}${(e && e.message) || e}` });
  }

  // The Griffel check (AB#6691124), where every page upload passes: a /genpage create, an edit-flow update and a browser-verify fix all go through this script, so a page whose
  // `makeStyles` writes one of the ten shorthands Griffel drops at runtime is refused here whether or not the skill's own gate (scripts/check-griffel-styles.js) was run before
  // it - the compile does not execute makeStyles, and the page would otherwise deploy and render without its border, colour or reset. It is made on the bytes read above,
  // which are the ones the page is written from.
  // A CREATE is refused here, before anything is read from the environment. An UPDATE is held to the check by what it ADDS: the page is already deployed, possibly with a key Griffel drops that an
  // earlier version of the plugin let through, and the same bytes sent again ship nothing new - so the file is compared with the deployed page, which an update reads anyway for
  // its base check, and only a key that page did not have stops the upload (below, once it is read).
  const styleProblems = griffelStyleProblems(checkedText).problems;
  // The checker command the message suggests names the file: as one argument no shell reads anything in, or - for a path a shell cannot be given literally - as a
  // placeholder, with the path named in a sentence instead (host/cli-failure.js commandArg; a path can come from an untrusted checkout). For an update it adds
  // `--existing`: the checker also judges the page's scroll context, which an already deployed page may lack, and holding it to that as a new page would turn a
  // Griffel fix into a layout rewrite the maker did not ask for - with `--existing` those findings are notes (references/rules.md, Styling gotchas 6).
  const griffelFile = commandArgOrPlaceholder(flags['code-file'], '<file>');
  const griffelWords = { surface: 'upload', subject: flags['code-file'], command: `node scripts/check-griffel-styles.js --file ${griffelFile.arg}${updating ? ' --existing' : ''}`, ...(griffelFile.note ? { note: griffelFile.note } : {}) };
  const stylesRefusal = (problems) => ({
    ok: false,
    code: 'griffel-shorthand',
    error: describeGriffelRefusal(problems, flags['code-file'], griffelWords),
    problems,
  });
  if (styleProblems.length && !updating) return refuse(stylesRefusal(styleProblems));
  return {
    prepared: {
      flags, checkedText, styleProblems, griffelWords, stylesRefusal,
      prompt, agentMessage, pageName, bindings, clearDataSources, overwriteDeployed, addToSitemap, draft, turnId,
      completing, updating, resumesCreate,
    },
  };
}

// The app whose pages lease and managed write fence the upload runs under, or null: an upload that names no app touches none.
const uploadAppId = (flags) => (typeof flags['app-id'] === 'string' && flags['app-id'] ? flags['app-id'] : null);

// The words for an input file that is not a plain file written in place (the files port's `linkProblem`), from what the host read of it:
// `facts` is null when nothing is there (the read reports that), `{ unreadable }` when it could not be inspected (the error's code), and
// otherwise `{ file, link, names }` - a regular file, a symbolic link or junction, and its count of names (hard links). Null for a plain file.
function linkProblemText(abs, facts) {
  if (!facts) return null;
  if (Object.prototype.hasOwnProperty.call(facts, 'unreadable')) return `${abs} could not be inspected (${facts.unreadable})`;
  if (facts.file && facts.names <= 1) return null;
  if (facts.link) return `${abs} is a symbolic link or junction, not a file written in place \u2014 writing it may have changed the file it points to; check that file, remove the link and re-run`;
  if (facts.file) return `${abs} is a hard link (${facts.names} names for one file), not a file written in place \u2014 writing it changed its other names too; check them, remove this one and re-run`;
  return `${abs} is not a plain file (a folder or a special file) \u2014 remove it and re-run`;
}

// The code of a refusal before the deploy is entered: the error's own; else, when the app's managed write fence could not be opened, the
// store it reads (managed-binding-store-unreadable); else the app the lease is keyed by could not be named (GENPAGE_APP_LEASE_UNRESOLVED).
function beforeDeployCode(e, { fenceUnopened = false } = {}) {
  if (e && typeof e.code === 'string' && e.code) return e.code;
  return fenceUnopened ? 'managed-binding-store-unreadable' : 'GENPAGE_APP_LEASE_UNRESOLVED';
}

module.exports = { prepareUpload, beginUpload, finishUpload, uploadAppId, classifyRun, completionMarker, textInput, linkProblemText, beforeDeployCode, KNOWN, NEED_VALUE, USAGE, KIND_REFUSALS };
