'use strict';
// A page an upload created and did not finish, finished by another command: `genpage.js add-to-app --code-file <file>`, which the upload's stops print. The base marker beside that file said
// `unfinished` (engine/state/genpage-base.js) and only an upload took that off, so once the page was published in Maker and placed by add-to-app every next edit still stopped: the run that
// finishes a page is held to all it was sent. add-to-app is told the file, and says so in the marker - once it has SEEN that the app that runs shows the page and that the published page is what is
// saved. It reads that itself: the placement before it may have found nothing to do, and says nothing of the page's own publish. A file with no such marker costs no request.
const path = require('node:path');
const { readMarker, finishMarker } = require('./genpage-base.js');
const { namesOf, leftOut } = require('../../engine/state/page-content-marks.js');

/**
 * @param {object} genpage the page backend
 * @param {{ appId: string, pageId: string, codeFile: string }} placed the placement that was just made
 * @returns {Promise<{ finished?: true, kept?: string[], warnings?: string[] }>} what the command adds to its answer; a marker that stays as it was is a warning, never a failure of the placement
 */
async function recordFinished(genpage, { appId, pageId, codeFile }) {
  const marker = readMarker(codeFile);
  if (!marker || !marker.unfinished || marker.pageId !== pageId || (marker.appId !== undefined && marker.appId !== appId)) return {};
  const still = (why) => ({ warnings: [`the page is placed, but the base marker beside ${codeFile} still says that it is unfinished, so the next upload of that file stops. ${why}`] });
  const again = 'and then run this same command again.';
  try {
    const shown = await genpage.enumeratePages(appId);
    if (!shown || shown.ok !== true) return still(`What the app that runs shows could not be read (${(shown && shown.error) || 'no answer'}): wait until it can be, ${again}`);
    if (!shown.pages.some((entry) => String(entry.pageId).toLowerCase() === pageId)) return still(`The app that runs does not show the page: publish the app, ${again}`);
    const page = await genpage.read(pageId);
    if (!await genpage.isLive(page)) return still(`What the page holds is not what is published: review it and publish page ${pageId} in Maker, ${again}`);
    const { kept } = finishMarker({ codeFile, pageId, appId, page });
    if (!kept.length) return { finished: true };
    const without = leftOut(kept);
    return {
      finished: true, kept: namesOf(kept),
      warnings: [`page ${pageId} is finished, with a change someone made since it was created (${namesOf(kept).join(', ')}).${without ? ` Make the next upload of ${codeFile} with ${without}, or it writes over what you kept.` : ''}${kept.includes('source') ? ` ${codeFile} does not have that change of the source: the next upload stops and shows it.` : ''}`],
    };
  } catch (error) {
    return still(`That could not be settled: ${(error && error.message) || error}`);
  }
}

// The answer of the placement `placing` of `command` (scripts/genpage.js parseCommand), with what was recorded of it.
async function andFinish(genpage, { args: { appId, pageId }, codeFile }, placing) {
  const payload = await placing;
  const { warnings = [], ...said } = await recordFinished(genpage, { appId: appId.toLowerCase(), pageId: pageId.toLowerCase(), codeFile });
  return { ...payload, ...said, ...(warnings.length ? { warnings: [...(payload.warnings || []), ...warnings] } : {}) };
}

// The file --code-file names. `fail` refuses the command line.
function codeFileOf(flags, fail) {
  if (flags.draft === true || flags['views-only'] === true) fail('--code-file records that the page is finished, and --draft and --views-only finish no page: leave it out');
  return path.resolve(String(flags['code-file']));
}

module.exports = { recordFinished, andFinish, codeFileOf };
