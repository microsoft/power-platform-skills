'use strict';
// The page upload of scripts/genpage-upload.js - one generative page created, updated or completed, published unless it is a draft, placed in an app's navigation when asked, and added
// to a solution - as rules over two ports (engine/contract/page-upload-ports.js): `environment`, the page backend the command line made, and `files`, the maker's disk with the stores
// kept on it (the base marker beside the code file, the app folder's turn records). What the upload does, flag by flag, and why, is said in the command line's header.
// Two phases, each taking exactly its own members, once, before its first effect (the first is page-upload-checks.js, re-exported here):
//   prepareUpload(flags, ports)  every check of the flags, the files and what the run is (a create, an update, a create its turn resumes, or the completion of a page an earlier run
//                                left unfinished), before the environment is asked anything. It answers `{ refused: payload }` - the printed refusal, nothing sent - or `{ prepared }`.
//   runUpload(prepared, ports)   under the app's pages lease when there is an app: what the run is, read again under a turn, then the update's guards, the write, the base marker,
//                                the placement and the solution. It answers `{ ok, payload }`, what to print; a throw is the command line's to report.
// What the command line keeps is its own: the arguments' parsing, the backend's construction and removal, the managed write fence and the pages lease (local files of the app's
// workspace), the throttle's warnings on stderr, telemetry and the printing.
const { takePorts } = require('../../support/required-ports.js');
const { PAGE_UPLOAD_PORTS } = require('../../contract/page-upload-ports.js');
const { dataSourcesOf } = require('./content.js');
const { griffelStyleProblems, griffelProblemsNotIn, describeGriffelWarning } = require('./griffel-styles.js');
const { checkPageName } = require('./page-name-taken.js');
// The first phase, and what the second reads again under a turn, are the checks' own module.
const { prepareUpload, beginUpload, finishUpload, uploadAppId, classifyRun, completionMarker, textInput, linkProblemText, beforeDeployCode, KNOWN, NEED_VALUE, USAGE, KIND_REFUSALS } = require('./page-upload-checks.js');

// Reads the deployed page once, for the update's guards: the base-marker comparison needs its source, and the Griffel check compares a file with it. It never rejects - a page that
// cannot be read is `deployedError`, and one that is not there says so (`notFound`), so the caller reaches its verdicts in its own order. `page` is the SDK's projection of the page
// (its `dataSources` are what an upload that names none leaves in place).
async function probeDeployedPage(genpage, pageId) {
  try {
    const page = await genpage.read(pageId);
    return { page, deployedText: page.source, deployedError: null, notFound: false };
  } catch (e) {
    return { page: null, deployedText: null, deployedError: (e && e.message) || String(e), notFound: !!(e && e.code === 'GENPAGE_NOT_FOUND') };
  }
}

// After a successful upload, record the hash of the file we sent. A readback whose hash equals that file (a BOM and a final CRLF are not a difference) confirms the service stored it:
// source 'upload'. A readback that differs must not become the trusted deployed hash - a save can land between the upload and the readback, and recording it would make the next update
// treat someone else's page as our base. Record the uploaded hash as 'upload-unverified', with the line delta, so the next update refuses deployed-changed until genpage-base.js check.
// A failed readback is the same unverified marker. The whole step is best-effort: the upload already succeeded, and a throw here would report that create as a failure without a page
// id, so a retry could create a second page. A failed marker write deletes any previous marker: a stale base is worse than no base. Answers the marker it wrote, or null when it wrote none.
// `unfinished` marks a page this upload CREATED and has not finished: it is recorded with the marker (host/genpage-base.js) so that naming the page again completes it
// (completionMarker) - and a marker that could not be written is no way to complete anything, which the caller has to know to say so (hence the answer).
async function recordObservedBase(args) {
  try {
    return await writeObservedBase(args);
  } catch (e) {
    args.warnings.push(`could not record a base marker (${(e && e.message) || e}) \u2014 a later update will refuse no-base until the page is recorded`);
    return null;
  }
}

async function writeObservedBase({ genpage, flags, pageId, base, warnings, checkedText, unfinished }) {
  const codeFile = flags['code-file'];
  // The marker sits beside the file the caller named, which must still be a regular file with one name: readPlainText refuses a link, or a file
  // that is gone, as it always did. What the marker records is the hash of the bytes that were checked and sent (`checkedText`) - never a new
  // read of the file, which may have been saved again since; a later check then sees that save as a local change, which it is.
  try {
    // On the store itself, as `base.readPlainText(path.resolve(codeFile))` always was: its method is looked up before the path is resolved.
    base.markerStore().readPlainText(base.resolve(codeFile));
  } catch (e) {
    warnings.push(`could not read ${codeFile} to record a base marker (${e.message}) \u2014 a later update will refuse no-base until the page is recorded`);
    try { base.deleteMarker(codeFile); } catch (del) {
      warnings.push(`the previous base marker could not be removed (${del.message})`);
    }
    return null;
  }
  const localText = checkedText;
  const localSha256 = base.pageHash(localText);
  let deployedSha256 = localSha256;
  let source = 'upload';
  try {
    const downloaded = (await genpage.read(pageId)).source;
    if (base.pageHash(downloaded) === localSha256) {
      source = 'upload';
      deployedSha256 = localSha256;
    } else {
      source = 'upload-unverified';
      deployedSha256 = localSha256;
      const lines = base.lineDelta(localText, downloaded);
      warnings.push(`the deployed page differs from what was just uploaded (${lines.added} lines added, ${lines.removed} removed) \u2014 the service rewrote it or another save landed right after, so the base marker records the uploaded file's hash as unverified. The next update will refuse deployed-changed until the page is compared with genpage-base.js check`);
    }
  } catch (e) {
    source = 'upload-unverified';
    deployedSha256 = localSha256;
    warnings.push(`could not re-read the deployed page to confirm its hash (${(e && e.message) || e}), so the base marker records the uploaded file's hash as unverified \u2014 a later update may refuse deployed-changed if the service rewrote the page`);
  }
  try {
    return base.writeMarker(codeFile, {
      version: 1,
      pageId,
      // No app for a page created without one: the marker then records the page alone, and the first update that names the app the page was placed in goes ahead on it (host/genpage-base.js compareWithMarker) and records the app.
      ...(flags['app-id'] ? { appId: flags['app-id'] } : {}),
      deployedSha256,
      localSha256,
      source,
      ...(unfinished ? { unfinished } : {}),
    });
  } catch (e) {
    warnings.push(`could not write the base marker (${e.message}) \u2014 a later update will refuse no-base until the page is recorded again`);
    try { base.deleteMarker(codeFile); } catch (del) {
      warnings.push(`the previous base marker could not be removed (${del.message})`);
    }
    return null;
  }
}

// The upload itself, once `prepareUpload` answered `{ prepared }`: under the app's pages lease when there is an app (the caller holds it).
// Answers { ok, payload }, what to print. The command line runs its steps itself, as it always ran them inside its lease: the ports taken
// (takeRunPorts) before the lease, then under it `await classifyRun` when there is a turn, then deployUpload - so the deploy starts, and
// its answer settles, at the turn of the microtask queue it always did.
async function runUpload(prepared, ports) {
  const taken = takeRunPorts(ports);
  const now = prepared.turnId ? await classifyRun({ flags: prepared.flags, base: taken.files, turnId: prepared.turnId }) : null;
  return deployUpload(prepared, taken, now);
}

const takeRunPorts = (ports) => takePorts('page upload', ports, PAGE_UPLOAD_PORTS.run);

// `taken` is takeRunPorts' answer; `now` what the run is, read again under a turn (classifyRun), or null without one. Answers { ok, payload }
// for a refusal, or the deploy's promise.
function deployUpload(prepared, taken, now) {
  const { environment: genpage, files: base } = taken;
  const { flags, turnId, addToSitemap, draft, styleProblems, stylesRefusal } = prepared;
  // Under the lease, a run under a turn reads what it IS again (classifyRun), and takes its obligations - finishing a placement an earlier run saved, proving the
  // page live in the app that runs - from what is held NOW. What was read above was read before the lease, and another run of the same turn may have bound it in
  // between: created the page, saved its placement, failed to publish the app and let the lease go. The backend reads the turn's record again when it writes and
  // resumes THAT create; a run that still took itself for a fresh create would place the page as an ordinary placement does - the saved navigation already shows
  // it, so nothing is written or published - and report the page finished while the app that runs does not show it. Every refusal that follows from what the run
  // is is checked again too: nothing has been read for the deploy or written yet, so one is a refusal with nothing done. Without a turn nothing is read again - no
  // other run binds anything for it - and its requests are as they were.
  if (turnId) {
    if (now.refusal) return { ok: false, payload: { ok: false, ...now.refusal } };
    const kindNow = { flags, ...now, addToSitemap, draft };
    const again = Object.values(KIND_REFUSALS).map((refusal) => refusal(kindNow)).find(Boolean);
    if (again) return { ok: false, payload: { ok: false, outcome: 'nothing', turnId, error: again } };
    if (styleProblems.length && !now.updating) return { ok: false, payload: { ok: false, outcome: 'nothing', turnId, ...stylesRefusal(styleProblems) } };
  }
  const kind = turnId ? now : prepared;
  return deploy({
    ...prepared, genpage, base,
    completing: kind.completing, updating: kind.updating, resumesCreate: kind.resumesCreate,
  });
}

// What an upload's result says, in the closed vocabulary of lib/telemetry/skill-completed.js - never a message, a name or an id.
//   ok           -> success; page created | updated | unchanged, placedInApp, addedToSolution
//   code griffel-shorthand, page-name-taken -> invalid-input (the page was refused before anything was written)
//   any other failed result -> deploy-failed;   a throw -> unexpected
function uploadCompletion({ ok, payload, error } = {}) {
  const eventInfo = { operation: 'page-upload' };
  if (error) return { outcome: 'failure', errorClass: 'unexpected', eventInfo };
  const p = payload || {};
  if (ok) {
    eventInfo.page = p.unchanged ? 'unchanged' : p.updated ? 'updated' : 'created';
    eventInfo.placedInApp = p.addedToSitemap === true;
    if (typeof p.addedToSolution === 'boolean') eventInfo.addedToSolution = p.addedToSolution;
    return { outcome: 'success', eventInfo };
  }
  if (typeof p.addedToSolution === 'boolean') eventInfo.addedToSolution = p.addedToSolution;
  return { outcome: 'failure', errorClass: p.code === 'griffel-shorthand' || p.code === 'page-name-taken' ? 'invalid-input' : 'deploy-failed', eventInfo };
}

// Everything after the flags and the files have been read and checked: an update's guards, the write, the base marker and the placement in an
// app. It RETURNS what to report - { ok, payload } - instead of reporting it, so that the command line can remove the backend's workspace first.
async function deploy(context) {
  const { flags, genpage, base, completing, checkedText, styleProblems, griffelWords, stylesRefusal, prompt, agentMessage, pageName, bindings, clearDataSources, overwriteDeployed, addToSitemap, draft, turnId, updating, resumesCreate } = context;
  // A draft asks the backend for a save and no publish, of the page and of every placement this upload makes (see the header).
  const draftAsk = draft ? { publish: false } : {};
  const done = (ok, payload) => ({ ok, payload });
  // A refusal of the page's own checks, before anything is sent to be written or a file is written (the deployed copy of 'deployed-changed' is a file,
  // so it is not one): the operation answers it so (outcome 'nothing'). The mark is beside the payload, not in it, so what the command line prints is as it was.
  const refuse = (payload) => ({ ok: false, payload, nothingWritten: true });
  let griffelWarnings = [];
  // The page's own checks, before anything is written. A CREATE has none left (its file was refused above if it was bad); an UPDATE reads the deployed page and compares.
  let overwroteDeployed = false;
  let deployed = null; // what the update's probe read: the page as the SDK projects it
  // The page's id as soon as it is known, kept outside the write's try: an update names it up front, and a create learns it from the backend - from its answer, or from the
  // error it raises once it has sent (`pageId`). Whatever fails after that, the failure carries it.
  let knownPageId = flags['page-id'] || null;
  // The solution the page joins (--solution), read before anything is read for the update or written: a name that is no unmanaged solution, or an environment that
  // cannot say the page table's component type, refuses the upload with nothing made. A system solution is not read (the backend answers it from its name).
  let solutionTarget = null;
  if (typeof flags.solution === 'string' && flags.solution.trim()) {
    try {
      solutionTarget = await genpage.solutionTarget(flags.solution);
    } catch (e) {
      return refuse({
        ok: false,
        ...(e && typeof e.code === 'string' && e.code ? { code: e.code } : {}),
        error: `nothing was written: the solution ${JSON.stringify(flags.solution.trim())} the page is to join cannot be used \u2014 ${(e && e.message) || e}`,
      });
    }
  }
  if (updating) {
    // An UPDATE must have a target that EXISTS, and it must be in the app it names: updating a real page through the wrong app would write
    // the page and attach its tables to an app that does not hold it. The page read is the existence proof - a page that is not there is a
    // 404, and an update of it is refused (it would never become a create, as an unknown id once did) - and the app's navigation is the
    // membership proof, SAVED layer included (what the designer holds is the app's page set the maker sees). The two are independent reads, so
    // they run together; the VERDICTS are still reached in order, existence first: a page that does not exist is reported as absent even if
    // the app listing also broke, and a listing that throws surfaces only when its verdict is reached.
    // A page this tool created and did not finish (`completing`) is not in the app's navigation yet - that is what is left to do - so for that page alone the base
    // marker is the proof, and the navigation is not read. Everything else about the update is as for any page.
    const settle = (fn) => Promise.resolve().then(fn).then((value) => ({ value }), (error) => ({ failed: true, error }));
    const [probeResult, membership] = await Promise.all([
      settle(() => probeDeployedPage(genpage, flags['page-id'])),
      completing ? { value: null } : settle(() => genpage.enumeratePages(flags['app-id'], { includeUnpublished: true })),
    ]);
    const probe = probeResult.value;
    if (probe.notFound) {
      return refuse({
        error: `page ${flags['page-id']} does not exist in this environment \u2014 refusing to "update" it. Check the id, or drop `
          + '--page-id to create a page deliberately.',
      });
    }
    if (!completing) {
      if (membership.failed) throw membership.error;
      const appPages = membership.value;
      if (!appPages || appPages.ok !== true) {
        return refuse({
          error: `cannot verify that page ${flags['page-id']} belongs to app ${flags['app-id']} `
            + `(${(appPages && appPages.error) || 'unknown reason'})`,
        });
      }
      const pages = Array.isArray(appPages.pages) ? appPages.pages : [];
      if (!pages.length) {
        return refuse({
          error: `app ${flags['app-id']} has no generative pages, or could not be found \u2014 cannot verify `
            + `that page ${flags['page-id']} belongs to it`,
        });
      }
      const pageInApp = pages.some((p) => String(p && p.pageId || '').toLowerCase() === String(flags['page-id']).toLowerCase());
      if (!pageInApp) {
        return refuse({
          error: `page ${flags['page-id']} is not in app ${flags['app-id']}'s navigation \u2014 updating it `
            + 'with this app id would attach its tables to that app; use the id of the app the page belongs to',
        });
      }
    }

    // The deployed page is read on EVERY update: the base-marker check needs its source, and so does the Griffel comparison. An unreadable
    // page is `deployed-unreadable`. `--overwrite-deployed` is the only bypass, and it is never the default. The read and the write are
    // separate calls; a save that lands between them (seconds) is not detected here - the write itself refuses a page whose version
    // moved after it was read.
    // An update that names no data sources, model, name or bindings leaves them as they are (the SDK writes only what differs), so nothing
    // of the page's own is read back and re-sent; `--clear-data-sources` unbinds on purpose.
    deployed = probe.page;
    if (probe.deployedError && !overwriteDeployed) {
      return refuse({
        ok: false,
        code: 'deployed-unreadable',
        pageId: flags['page-id'],
        appId: flags['app-id'],
        error: `cannot read the deployed page ${flags['page-id']} (${probe.deployedError}) \u2014 refusing to update, `
          + 'because the page may have changed and this upload would replace it unseen. Pass --overwrite-deployed '
          + 'to replace it deliberately, or retry when the page can be read.',
      });
    }
    // The Griffel check for an UPDATE (see the create check above): what the deployed page already has ships nothing new. A file that IS the deployed page's text (a BOM and final
    // CRLF are not a difference) is a re-send as it is, so none of its problems is new; otherwise a key counts as already there when the deployed page has it (griffelProblemsNotIn).
    // Only a key, or a call the checker cannot read, that the deployed page did not have stops the upload - and --overwrite-deployed is no way past it: that flag is about edits made
    // to the deployed page, not about what this file writes. When the deployed page could not be read (possible only under --overwrite-deployed) nothing says which keys it had; the
    // page exists, and the release before this check updated it as it was, so the update goes on with a warning - as the build does for a page it has no record of.
    if (styleProblems.length) {
      if (probe.deployedText === null) {
        griffelWarnings = [describeGriffelWarning(styleProblems, flags['code-file'], { ...griffelWords, standing: 'undetermined' })];
      } else {
        const sameAsDeployed = base.pageHash(checkedText) === base.pageHash(probe.deployedText);
        const { added, inherited } = sameAsDeployed
          ? { added: [], inherited: styleProblems }
          : griffelProblemsNotIn(styleProblems, griffelStyleProblems(probe.deployedText).problems);
        if (added.length) return refuse(stylesRefusal(added));
        griffelWarnings = [describeGriffelWarning(inherited, flags['code-file'], { ...griffelWords, standing: 'inherited' })];
      }
    }
    if (overwriteDeployed) {
      overwroteDeployed = true;
    } else {
      const marker = base.readMarker(flags['code-file']);
      const cmp = base.compareWithMarker(marker, {
        pageId: flags['page-id'],
        appId: flags['app-id'],
        deployedText: probe.deployedText,
      });
      if (cmp.marker !== 'present') {
        const why = marker
          ? `the base marker next to ${flags['code-file']} is for page ${marker.pageId}${marker.appId ? ` in app ${marker.appId}` : ''}, not page ${flags['page-id']} in app ${flags['app-id']}`
          : `no base marker for page ${flags['page-id']} in app ${flags['app-id']} next to ${flags['code-file']}`;
        return refuse({
          ok: false,
          code: 'no-base',
          pageId: flags['page-id'],
          appId: flags['app-id'],
          error: `${why} \u2014 refusing to update, because the deployed page may have changed since this file was downloaded or generated. `
            + 'Record a base with genpage-base.js record, or pass --overwrite-deployed to replace the deployed page deliberately.',
        });
      }
      if (cmp.deployed === 'changed') {
        const lines = base.lineDelta(checkedText, probe.deployedText);
        let deployedCopy;
        let copyError;
        try {
          const copyPath = base.deployedCopyPath(flags['code-file']);
          base.writeText(copyPath, probe.deployedText);
          deployedCopy = copyPath;
        } catch (e) {
          copyError = e.message;
        }
        return done(false, {
          ok: false,
          code: 'deployed-changed',
          pageId: flags['page-id'],
          appId: flags['app-id'],
          deployedCopy,
          lines,
          error: `the deployed page ${flags['page-id']} has changed since the base marker was recorded `
            + `(${lines.added} lines added, ${lines.removed} removed versus ${flags['code-file']}) \u2014 refusing to update, `
            + 'because this upload would discard those edits. '
            + (deployedCopy ? `A copy of the deployed page is at ${deployedCopy}. ` : '')
            + (copyError ? `The deployed copy could not be written (${copyError}). ` : '')
            + 'Merge it, or pass --overwrite-deployed to replace the deployed page deliberately.',
        });
      }
    }
  }
  // A create that places its page stops on a title the app's navigation already has (engine/features/pages/page-name-taken.js): run a second time without --page-id, it made a second page and a second entry under that title. It reads the titles in the environment's base language, and the placement below titles its entry in that same answer (`named.languageCode`) instead of asking again.
  // checkPageName checks the backend and the store it is handed have their members (requirePorts), so it is handed those two themselves.
  const named = !updating && !resumesCreate && addToSitemap && flags['app-id'] ? await checkPageName({ genpage: genpage.backend(), base: base.markerStore(), appId: flags['app-id'], title: pageName.value || 'Generative page', codeFile: flags['code-file'], turnId }) : {};
  if (named.refusal) return refuse(named.refusal);

  // Under a turn, everything this upload will do beyond the page - the app, the solution, overwriting a changed deployed page, and the placement with the title, tables
  // and language it writes - is frozen HERE, after every gate and before the write, and bound with the page (host/page-turn-intent.js turnContextOf): a retry that would
  // do any of it differently is another request and is refused with nothing written. The placement below uses these values and reads nothing again. The base
  // language a placement titles its entry in is read now, before the write, so a run that cannot read it writes nothing (without a turn it is read after the write).
  const tableList = dataSourcesOf(clearDataSources ? [] : (flags['data-sources'] || (deployed && deployed.dataSources) || [])) || [];
  const placing = addToSitemap && !!flags['app-id'];
  let turnContext;
  let envelopeTitle;
  let envelopeLanguage;
  if (turnId) {
    envelopeTitle = pageName.value || (updating ? (deployed && deployed.name) : 'Generative page');
    if (placing && (typeof envelopeTitle !== 'string' || !envelopeTitle.trim())) {
      return done(false, { ok: false, outcome: 'nothing', turnId, error: `nothing was written: page ${flags['page-id']} has no name to title its entry in app ${flags['app-id']}'s navigation with. Pass --name.` });
    }
    if (placing) {
      try {
        envelopeLanguage = named.languageCode ?? await genpage.baseLanguage();
      } catch (e) {
        return done(false, { ok: false, outcome: 'nothing', turnId, error: `nothing was written: the environment's base language, which the page's entry in app ${flags['app-id']}'s navigation is titled in, could not be read (${(e && e.message) || e}). Run the same command again, with the same --turn-id, once it can be read.` });
      }
    }
    const tables = { explicit: clearDataSources || !!flags['data-sources'], value: tableList };
    // A draft's placement is a draft too (see the header), so the navigation the turn binds is saved, not published: the same turn cannot later publish it.
    const publication = draft ? 'draft' : 'publish';
    turnContext = {
      operation: updating ? 'upload-update' : 'upload-create',
      appId: flags['app-id'] || null,
      solution: solutionTarget ? solutionTarget.uniqueName : null,
      overwriteDeployed,
      navigation: !flags['app-id'] ? null : placing
        ? { operation: 'place', title: { explicit: pageName.value !== undefined && pageName.value !== '', value: envelopeTitle }, tables, language: { explicit: false, value: envelopeLanguage }, publication }
        : { operation: 'pin-views', title: null, tables, language: null, publication },
    };
  }
  const turnArgs = turnId ? { turnId, turnContext } : {};
  // The write's answer, outside the try: a failure after it still reports the turn it was made under.
  let written;

  // The page is written from the bytes checked above - `checkedText` is what the Griffel check, the comparison with the deployed page and the base marker's hash were made on -
  // and never from a new read of the file, which may have been saved again since. There is no copy of it to stage for a process to read: the SDK takes the text.
  try {
    written = updating
      ? await genpage.update(flags['page-id'], {
        source: checkedText,
        name: pageName.value || undefined,
        prompt: prompt.value,
        agentMessage: agentMessage.value,
        // An omitted data-source list leaves the page's own; `--clear-data-sources` is the one way to empty it.
        dataSources: clearDataSources ? [] : (flags['data-sources'] || undefined),
        model: flags.model || undefined,
        ...bindings,
        caller: 'upload',
        appId: flags['app-id'],
        sourceFile: flags['code-file'],
        ...draftAsk,
        ...turnArgs,
      })
      : await genpage.create({
        source: checkedText,
        name: pageName.value || undefined,
        prompt: prompt.value,
        agentMessage: agentMessage.value,
        dataSources: flags['data-sources'] || undefined,
        model: flags.model || undefined,
        ...bindings,
        ...draftAsk,
        // A create resumed under its turn names the page its record holds; the library reads it before anything is sent.
        ...turnArgs,
        ...(turnId && flags['page-id'] ? { pageId: flags['page-id'] } : {}),
      });
    const pageId = (written && (written.pageId || written.id)) || null;
    knownPageId = pageId || knownPageId;
    const warnings = [...griffelWarnings, ...((written && written.warnings) || [])];
    // The page is written (and may be published): from here on a failure is reported WITH the page's id, so the caller can go on from it.
    // `pageId` is the one value a caller needs in order to continue (placing the page in an app, a follow-up edit).
    const failed = (error) => ({ ok: false, pageId, ...(flags['app-id'] ? { appId: flags['app-id'] } : {}), ...(written && written.turn ? { turn: written.turn } : {}), ...(written?.publish?.code === 'publish-owed' ? { code: 'publish-owed' } : {}), error });
    // An upload that CREATED the page, or is completing one that was created, is not finished until the page is published and - when it was asked to place it - placed.
    // Until then the base marker says what is left (`unfinished`: `place`, or `publish`), and that is what lets the page be completed by naming it again (completionMarker).
    const creating = !updating;
    // A draft is finished when it is saved, as asked: it is never an unfinished upload that naming the page again would complete - that completion publishes (prepareUpload refuses it).
    const finishing = !draft && (creating || !!completing);
    // What the page now is, for a sentence that goes on to say what else is or is not done.
    const writtenAs = `${creating ? 'created' : 'saved'} ${draft ? 'as a draft (not published)' : 'and published'}`;
    // A draft placement that is not done is made by the page CLI's own draft placement: naming the page again would be refused (it is in no navigation yet).
    const draftPlaceVerb = `node scripts/genpage.js add-to-app --env ${flags.env} --app-id ${flags['app-id']} --page-id ${pageId} --draft`;
    const joinToo = solutionTarget && !solutionTarget.systemSolution ? /* said wherever add-to-app is advised */ ` It does not add the page to solution ${solutionTarget.uniqueName}: run node scripts/add-page-to-solution.js ${flags.env} ${solutionTarget.uniqueName} --page-ids ${pageId} after it.` : '';
    const publishFailed = !!(written && written.publish && written.publish.kind === 'failed');
    const placementWanted = addToSitemap && !!flags['app-id'];
    // After the write, not before it is reported: the readback inside recordObservedBase is a read like any other, and the backend is disposed only when this returns.
    const unfinished = finishing ? (placementWanted ? 'place' : (publishFailed ? 'publish' : undefined)) : undefined;
    const recorded = pageId ? await recordObservedBase({ genpage, flags, pageId, base, warnings, checkedText, unfinished }) : null;
    const tables = clearDataSources ? [] : (flags['data-sources'] || (deployed && deployed.dataSources) || []);
    if (publishFailed) {
      const detail = written.publish.detail, addToApp = `node scripts/genpage.js add-to-app --env ${flags.env} --app-id ${flags['app-id']} --page-id ${pageId}`, viewsLeft = !!flags['app-id'] && (dataSourcesOf(tables) || []).length > 0;
      // One that may have been applied (its answer lost, cut, or a gateway's) is not said to be live or not: a second publish puts live whatever the draft holds by then, so the published page is looked at first.
      const doubt = written.publish.code === 'publish-owed' || require('../../transport/retry-policy.js').maybeApplied(written.publish.cause);
      const unknown = `its publish was sent and failed (${detail}), so it may have taken effect: whether the page is live is not known. Check the published page first. If it does not show this content: `;
      if (!finishing) {
        if (doubt) return done(false, failed(`page ${pageId} was updated and saved, but ${unknown}run the upload again as an update (--page-id ${pageId}), which publishes it: a page that already holds the content is published, not written again.${viewsLeft ? ` If it does, what is left is to add the default views of the tables it reads to the app: ${addToApp}, which adds any that are missing (publishing the app for them) and does not publish the page again.` : ''}`));
        return done(false, failed(`page ${pageId} was updated and saved, but publishing it failed (${detail}) \u2014 the runtime still serves the previously published copy. Run the upload again as an update (--page-id ${pageId}) to publish it: a page that already holds the content is published, not written again.`));
      }
      // A page that was just created is in no app's navigation, so run as an update it would be refused for that; the marker is what lets exactly this page through.
      const way = recorded
        ? `To finish it, run the same command again with --page-id ${pageId} added and nothing else changed: the base marker beside ${flags['code-file']} records that this upload created the page and did not finish it, so that run publishes it${placementWanted ? ' and places it in the app' : ''} without the check of the app's navigation an ordinary update makes \u2014 for this page only \u2014 and a page that already holds the content is published, not written again.`
        : `The base marker that would let this tool finish it could not be written, so publish page ${pageId} in Maker, or delete it (after asking the user \u2014 it is permanent: node scripts/genpage.js delete --env ${flags.env} --page-id ${pageId} --allow-destructive) and create it again.`;
      return done(false, failed(`page ${pageId} was ${creating ? 'created' : 'saved'}, but ${doubt ? `${unknown}${way}${placementWanted ? ` If it does, only its placement is left: ${addToApp}.${joinToo}` : viewsLeft ? ` If it does, what is left is to add the default views of the tables it reads to the app: ${addToApp} --views-only, which leaves the app's navigation as it is (publishing the app for the views) and does not publish the page again.` : ''}` : `publishing it failed (${detail}) \u2014 it is not live yet. ${way}`}`));
    }
    let placement = null;
    // Placing the page in an app is an edit of that app, which pac's `--add-to-sitemap` did with the upload: the page becomes a sub-area of the
    // app's navigation, and the default view of each table the page reads joins the app's components so the maker's "/" picker lists it.
    // An upload that names an app but no placement pins the views alone (as pac did). A failed PLACEMENT is a failure - the page is written but not
    // in the app - while failing to pin views is only a warning, since the page works without them. An upload with nothing to place and no table to pin
    // does not touch the app at all: placing reads it, and a read that was not needed could only fail.
    // Completing a placement an earlier run began: that run may have SAVED the navigation and failed to publish the app, which leaves nothing to write and the app
    // still to publish - so the backend is told to finish it: publish the app, and check that the page shows in the navigation that runs. It throws when it cannot
    // (the publish failed, or the published navigation does not show the page), and the marker is cleared only after it returns.
    const finishingPlacement = !!(completing && completing.unfinished === 'place' && addToSitemap && flags['app-id']);
    // A run that resumes a create under a turn with NO completion marker for its page cannot tell from the marker whether an earlier run left the placement saved and
    // unpublished: the marker's write may have failed, it may be gone or malformed - and it is just as absent when the earlier run never reached the placement (its whole
    // answer was lost). An ordinary placement would find the page in the saved navigation, write nothing, publish nothing and report it placed. So this run asks the APP,
    // as `add-to-app` does (`finishIfUnpublished`): the app is published, and proven, unless its published navigation already shows the page. The turn record only says
    // which page; what is published is this request's own placement (its envelope binds the app, title, tables and publication), so the record grants nothing more.
    // A draft resumed under its turn publishes nothing (its turn binds `publication: 'draft'`), so there is no publication to prove, and the backend refuses to finish a draft placement.
    const provingPlacement = !!(resumesCreate && !draft && !completing && addToSitemap && flags['app-id']);
    if (pageId && flags['app-id'] && (addToSitemap || (dataSourcesOf(tables) || []).length)) {
      // The title of the page's entry in the navigation is written in the environment's BASE language: a title in a language the environment has not provisioned does not show, and the SDK
      // writes one in its own default, 1033, when it is told nothing - an English entry in a German-only environment, reported as a success. `genpage.js add-to-app` reads the language for the
      // same reason, with the same operation, and so does the run that completes a placement an earlier one began: it is this placement again. An unreadable language fails the placement,
      // nothing guessed in its place - as it fails `add-to-app`: the page is written and the marker says what is left. A pin has no title to write, so an upload that places no page asks the
      // environment nothing.
      let languageCode;
      if (addToSitemap) {
        try {
          languageCode = turnContext ? envelopeLanguage : (named.languageCode ?? await genpage.baseLanguage());
        } catch (e) {
          // The READ failed, not the placement: the app was never read or touched, so the only thing known of its navigation is that this run changed nothing in it, and that is all this says. "NOT added ... add
          // the page in Maker" would be false for a page an earlier run already put in the app's saved navigation (its publish is what failed) or even in the published one, and it would send the user to add
          // a page the navigation holds. Only the run that completes a placement an earlier one began (`finishingPlacement`) can be in that case, so only it says it did not look at what that run left; a page
          // this run created is in no navigation, and one created with no app begins its first placement here. `saved` is not set: it claims a saved navigation, which on a first attempt does not exist.
          // The marker was written before this (`unfinished: 'place'`), so the same command completes the placement once the language can be read. The read's own words
          // (`HTTP 503 from .../organizations?$select=languagecode: ...`) do not say what was being read or why it matters here.
          const left = finishingPlacement ? ', and did not look at what an earlier run saved or published there, so the page may already be in it' : '';
          const verb = `node scripts/genpage.js add-to-app --env ${flags.env} --app-id ${flags['app-id']} --page-id ${pageId}`;
          const way = draft
            ? `Once the language can be read, ${draftPlaceVerb} places it as a draft.${joinToo}`
            : recorded
              ? `To finish it, run the same command again with --page-id ${pageId} added and nothing else changed, once the language can be read: the page is already published, so only its placement is made, for this page only (the base marker beside ${flags['code-file']} records that it is not done). Or run ${verb}, which places the page, or finishes a placement that was saved, whichever is left.${joinToo}`
              : `Once the language can be read, ${verb} places the page, or finishes a placement that was saved, whichever is left.${joinToo}`;
          return done(false, failed(`page ${pageId} was ${writtenAs}, but its placement in app ${flags['app-id']}'s navigation is unfinished: the environment's base language, which the entry's title is written in, could not be read (${(e && e.message) || e}); no other language is assumed in its place. This run changed nothing in the app's navigation${left}. ${way}`));
        }
      }
      try {
        // On the backend itself: its method is looked up before the plan below is built (reading the written page's name).
        placement = await genpage.backend().placeInApp(flags['app-id'], {
          pages: addToSitemap ? [{ pageId, title: turnContext ? envelopeTitle : (written && written.name) || pageName.value || (deployed && deployed.name) }] : [],
          dataSources: turnContext ? tableList : tables,
          ...(languageCode === undefined ? {} : { languageCode }),
          ...(finishingPlacement ? { finish: true } : {}),
          // Spelled out, not through draftAsk: genpage-sdk-draft.test.js scans every placeInApp call for a draft, to keep the build's own placement free of one.
          ...(draft ? { publish: false } : {}),
          ...(provingPlacement ? { finishIfUnpublished: true } : {}),
        });
        for (const w of placement.warnings || []) warnings.push(w);
        // A resumed create's placement is finished only on proof that the app that RUNS shows the page. `placeInApp` publishes the app and then reads its published
        // navigation; when that read fails it does not throw - it answers `provedPublished: false` with a warning (the publish was accepted and may yet take effect),
        // which is enough for an ordinary completion but not for a turn, whose retry trusts that a finished answer is final. So under a resumed create that answer is an
        // unfinished placement: coded, the marker this run wrote left at `unfinished: 'place'`, and the same command again reads the published navigation once more.
        // An answer with no `provedPublished` at all is the backend's no-write return: it READ the published navigation and found the page there, which is the proof.
        if (resumesCreate && (finishingPlacement || provingPlacement) && placement.provedPublished === false) {
          return done(false, {
            ...failed(`page ${pageId} was ${writtenAs}, and it is placed in app ${flags['app-id']}'s saved navigation, and the app was published, but its published navigation could not be read back to prove that the page shows in it, so the placement is not reported finished. To finish it, run the same command again with the same turn id and nothing else changed: the app's published navigation is read again, and the app is published again and checked unless it already shows the page.`),
            code: 'GENPAGE_APP_PUBLISH_UNPROVEN',
            ...(warnings.length ? { warnings } : {}),
          });
        }
      } catch (e) {
        if (e?.code === 'publish-owed') return done(false, { ...failed(`page ${pageId} was ${writtenAs}, but the app's publish is owed: ${e.message}`), code: e.code });
        if (addToSitemap) {
          // Under a turn the failure carries the backend's code (`GENPAGE_APP_PUBLISH_FAILED`, `GENPAGE_APP_PUBLISH_UNPROVEN`, ...), so a host that retries the turn can tell an
          // unfinished placement from a finished one without reading the words. Without a turn the answer is as it was.
          const coded = turnContext && e && typeof e.code === 'string' ? { code: e.code } : {};
          // A placement the backend SAVED and could not publish, or whose publish it could not see in what runs (`saved: true`), did not fail: the page is in the app's saved navigation, and the app's publish
          // is what is left. "NOT added ... add the page in Maker" sent the user to add a page the navigation already holds.
          if (e && e.saved === true) {
            // Under a turn with no marker written, the same command still finishes it: the resumed create asks the app (`provingPlacement`) instead of the marker.
            const finish = recorded && finishing
              ? ` To finish it, run the same command again with --page-id ${pageId} added and nothing else changed: the page is already published and placed, so only the app is published again and checked (the base marker beside ${flags['code-file']} records that it is not done).`
              : turnContext && finishing
                ? ` To finish it, run the same command again with the same turn id and nothing else changed: the app's published navigation is read, and the app is published again and checked unless it already shows the page.`
                : '';
            return done(false, { ...failed(`page ${pageId} was ${writtenAs}, and it is placed in app ${flags['app-id']}'s saved navigation, but the app's publish is not finished: ${(e && e.message) || e}.${finish}`), ...coded });
          }
          const again = recorded && finishing
            ? `, or run the same command again with --page-id ${pageId} added and nothing else changed: the page is already published, so only its placement is made, for this page only (the base marker beside ${flags['code-file']} records that it is not done)`
            : '';
          return done(false, { ...failed(`page ${pageId} was ${writtenAs}, but NOT added to app ${flags['app-id']}'s navigation: ${(e && e.message) || e}. `
            + `Add the page to the app navigation with node scripts/genpage.js add-to-app --env ${flags.env} --app-id ${flags['app-id']} --page-id ${pageId}${draft ? ' --draft' : ''}${again}.${joinToo}`), ...coded });
        }
        warnings.push(`the page was written, but its tables' default views could not be added to app ${flags['app-id']}'s components, so the maker's "/" picker may not list them (${(e && e.message) || e})`);
      }
    }
    // Published, and placed where it was asked to be: the page is finished, and the marker stops saying it is not.
    if (recorded && recorded.unfinished) {
      try { base.markerStore().writeMarker(flags['code-file'], { ...recorded, unfinished: false }); } catch (e) {
        warnings.push(`could not clear the base marker's unfinished state (${(e && e.message) || e}) \u2014 running the same command with --page-id ${pageId} completes the page again, which changes nothing`);
      }
    }
    // The solution the page joins, last: the page is written, published and placed by now, so an add that fails leaves a page that works and is not in the
    // solution. That is a failure, said with the one command that adds the page - never a second create, which would make a second page.
    let solutionFacts = {};
    if (solutionTarget) {
      const where = solutionTarget.uniqueName;
      try {
        const joined = await genpage.addToSolution(pageId, solutionTarget);
        solutionFacts = { solution: where, addedToSolution: !!(joined && joined.added), ...(solutionTarget.systemSolution ? { systemSolution: true } : {}) };
      } catch (e) {
        const placedText = placement && placement.added && placement.added.length ? ` and placed in app ${flags['app-id']}'s navigation` : '';
        return done(false, {
          ...failed(`page ${pageId} was ${writtenAs}${placedText}, but it was NOT added to solution ${where}: ${(e && e.message) || e}. `
            + `Do not create it again: add it with node scripts/add-page-to-solution.js ${flags.env} ${where} --page-ids ${pageId} (a page the solution already holds is accepted, so running it again changes nothing).`),
          code: 'solution-add-failed',
          solution: where,
          addedToSolution: false,
          ...(warnings.length ? { warnings } : {}),
        });
      }
    }
    return done(true, {
      ok: true,
      pageId,
      ...(flags['app-id'] ? { appId: flags['app-id'] } : {}),
      ...(overwroteDeployed ? { overwroteDeployed: true } : {}),
      updated: updating,
      ...(written && written.unchanged ? { unchanged: true } : {}),
      ...(placement && placement.added && placement.added.length ? { addedToSitemap: true } : {}),
      // A draft's answer is the backend's, as it gave it (see the header): nothing here reads `draftFingerprint` as a publish, and no `fingerprint` is made from it.
      // `pendingPublish` is the page's, or true when the page saved nothing new and the placement did save something that waits for a publish.
      ...(draft ? {
        draft: true,
        publish: written && written.publish,
        saved: !!(written && written.saved),
        pendingPublish: placement && placement.pendingPublish === true ? true : (written ? written.pendingPublish : null),
        draftFingerprint: written && written.draftFingerprint,
        ...(placement && placement.placementState ? { placementState: placement.placementState } : {}),
      } : {}),
      ...solutionFacts,
      ...(written && written.turn ? { turn: written.turn } : {}),
      ...(warnings.length ? { warnings } : {}),
    });
  } catch (e) {
    // Everything the backend knows about a failed write goes out with it: the page's id (an unknown outcome has one to look for), whether anything was written, and the SDK's own code; a rerun's refusal adds the one fact it names (recoveryRefusal). The page's id is the one known BEFORE the try or learned in it - a failure after the write cannot drop it.
    const id = (e && e.pageId) || knownPageId;
    return done(false, {
      error: e && e.message ? e.message : String(e),
      ...(id ? { pageId: id, ...(flags['app-id'] ? { appId: flags['app-id'] } : {}) } : {}),
      ...(e && e.outcome ? { outcome: e.outcome } : {}), ...RecoveryRefusal.factsOf(e),
      ...(e && typeof e.code === 'string' && e.code ? { code: e.code } : {}),
      ...(written && written.turn ? { turn: written.turn } : turnId ? { turnId } : {}),
    });
  }
}

// A rerun's refusal of a recorded create (scripts/host/page-create-record.js): `outcome: 'nothing'` and one fact, `existingPageId` or `record`, in a private field read only by deploy's report of a failure (`#facts in e` reads no getter and no Proxy trap), so no other error - whatever it carries - can add an output field or change one.
const REFUSAL_FACT = Object.freeze({ __proto__: null, 'page-create-pending': 'existingPageId', 'page-create-unresolved': 'record' });
class RecoveryRefusal extends Error {
  #facts; constructor(message, code, facts) {
    const key = typeof code === 'string' ? REFUSAL_FACT[code] : undefined;
    const d = key && facts !== null && typeof facts === 'object' && Reflect.ownKeys(facts).length === 1 ? Object.getOwnPropertyDescriptor(facts, key) : undefined;
    if (typeof message !== 'string' || !d || !('value' in d) || typeof d.value !== 'string') throw new TypeError(`recoveryRefusal: ${key ? `${code} takes one string ${key}` : 'not a refusal of a recorded create'}`);
    super(message); this.#facts = Object.freeze({ [key]: d.value }); this.code = code; this.outcome = 'nothing';
  }
  static factsOf(e) { return e !== null && typeof e === 'object' && #facts in e ? e.#facts : null; }
}
function recoveryRefusal(message, code, facts) { return new RecoveryRefusal(message, code, facts); }

module.exports = { prepareUpload, beginUpload, finishUpload, classifyRun, runUpload, takeRunPorts, deployUpload, uploadAppId, uploadCompletion, textInput, linkProblemText, beforeDeployCode, recoveryRefusal, KNOWN, NEED_VALUE, USAGE, KIND_REFUSALS };
