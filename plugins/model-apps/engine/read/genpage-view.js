'use strict';

// The two generative-page reads a download makes - the environment's page list and one page as the server holds it - over an SDK
// it is handed. The page backend (scripts/host/genpage-sdk.js) answers its `enumerateEnv` and `read` with these, around its own
// SDK and its throttle budget; a download that reads through an SDK it was handed, with no budget of its own, gets the same
// answers and the same errors from `genpageReadView(sdk)`. Nothing here sends anything the SDK does not send.

const { genpageError } = require('../features/pages/content.js');
const { withCause } = require('../support/with-cause.js');

// A page's or an app's id. Defined in the data-only contract/operation-inputs.js, which page.sharedCheck's descriptor reads without
// evaluating this module (it requires the page content rules).
const { GUID_RE } = require('../contract/operation-inputs.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them
function messageOf(error) {
  // A file response with no HTTP status can carry the page source as the new SDK's error text.
  // The file did not complete; its bytes are not a diagnostic.
  if (error?.code === 'CONNECTION_ERROR' && !(error.statusCode > 0) && typeof error.url === 'string'
    && /\/filecontent\/\$value(?:\?|$)/.test(error.url)) {
    return `Transport failure reaching ${error.url.split('?')[0]}: request failed`;
  }
  return String((error && error.message) || error);
}
const codeOf = (error) => (error && typeof error.code === 'string' && error.code ? { code: error.code } : {});

// Every page of the environment - drafts included, and with the name the page's own row holds. One SDK list (paged); a listing
// that cannot be read is `ok: false`, never an empty environment - a caller that decides between creating a page and reusing one
// stops on it. `ids` are lower-cased, for case-insensitive set membership. `sdkOf()` answers the SDK (and may throw: that is a
// listing that could not be read, too).
async function enumerateGenPages(sdkOf) {
  try {
    const list = await familiesOf(await sdkOf()).session.fetchArtifactList('genPage');
    const pages = list.map((p) => ({ pageId: String(p.id), name: String(p.name === undefined || p.name === null ? '' : p.name) }));
    return { ok: true, ids: pages.map((p) => p.pageId.toLowerCase()), pages };
  } catch (error) {
    return withCause({ ok: false, ids: [], error: `could not list the environment's generative pages: ${messageOf(error)}`, ...codeOf(error) }, error);
  }
}

// The page as the server holds it now - the draft layer, the one a push compares against - replacing any copy in the workspace.
// `overwrite` is what makes this a read of the SERVER: without it the SDK hands back a copy that holds unpushed edits instead of
// fetching (an operation that failed can leave one), which would be the wrong answer to "what did the write do?".
//   { kind: 'present', page }   the page
//   { kind: 'absent' }          no such page (HTTP 404 for its row; drafts are readable, so a 404 is not "unpublished")
//   { kind: 'unreadable', error }
async function readServerPage(sdk, id) {
  try {
    return { kind: 'present', page: await familiesOf(sdk).session.fetchArtifact('genPage', id, { overwrite: true }) };
  } catch (error) {
    if (error && error.code === 'CONNECTION_ERROR' && error.statusCode === 404) return { kind: 'absent' };
    return { kind: 'unreadable', error };
  }
}

const unreadableError = (message, error) => genpageError(message, { code: 'GENPAGE_UNREADABLE', cause: error });

// `readServerPage`'s answer as the page or the typed error a caller reads: `GENPAGE_NOT_FOUND` / `GENPAGE_UNREADABLE`.
// `unreadable(message, error)` makes the error of a page that could not be read - the backend's own judges a throttle its budget
// declined to wait for - and is called in the same turn the read settled.
async function presentServerPage(sdk, id, unreadable = unreadableError) {
  const found = await readServerPage(sdk, id);
  if (found.kind === 'absent') throw genpageError(`page ${id} does not exist in this environment`, { code: 'GENPAGE_NOT_FOUND' });
  if (found.kind === 'unreadable') throw unreadable(`could not read page ${id}: ${messageOf(found.error)}`, found.error);
  return found.page;
}

// One page as the SDK projects it: { id, name, source, dataSources, model, firstPrompt, firstAgentMessage, conversation,
// connectorBindings, actionBindings, bag }. It throws - with a `code` - for an id that is not one (`GENPAGE_ID_INVALID`), a page
// that is not there (`GENPAGE_NOT_FOUND`), one that cannot be read (`GENPAGE_UNREADABLE`), and one the SDK cannot project
// semantically (`GENPAGE_NO_SOURCE`): a page whose rows are not laid out as the maker lays them out is held as raw files, with
// no `source`, and is reported - never answered as a page with an empty source, which a caller would check, compare and
// overwrite as if it were one. `present(sdk, id)` reads it (presentServerPage when not given).
async function readGenPage(pageId, sdkOf, present = presentServerPage) {
  if (!GUID_RE.test(String(pageId || ''))) throw genpageError(`'${pageId}' is not a page id`, { code: 'GENPAGE_ID_INVALID' });
  const sdk = await sdkOf();
  const page = await present(sdk, pageId);
  if (typeof page.source !== 'string') {
    throw genpageError(`page ${pageId} (${JSON.stringify(page.name)}) has no source this tool can read: its rows are not laid out as the maker lays them out, so it is held as raw files, which are neither read nor compared as an empty page. Open it in Maker.`, { code: 'GENPAGE_NO_SOURCE' });
  }
  return page;
}

// The read view a download hands readModelApp over `sdk`: `{ enumerateEnv, read }`, the page backend's two read answers. Frozen and
// with no prototype, like the facade it reads through: it carries no inherited member a caller could reach or replace.
function genpageReadView(sdk) {
  const sdkOf = async () => sdk;
  const view = Object.create(null);
  view.enumerateEnv = () => enumerateGenPages(sdkOf);
  view.read = (pageId) => readGenPage(pageId, sdkOf);
  return Object.freeze(view);
}

module.exports = { GUID_RE, enumerateGenPages, readServerPage, presentServerPage, readGenPage, genpageReadView };
