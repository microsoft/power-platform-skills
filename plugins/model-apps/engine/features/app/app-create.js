'use strict';
// app.create's rules and its run: an app that opens on the given generative pages - the checks (each refusal says why, and nothing is
// written until every one has passed), the reads they need, the app and its site map, the solution, the publish, and what a create
// that failed after its push began left behind, read back from the platform. Moved from scripts/apps.js `create` unchanged in order
// and wording; what the command line sends, prints and exits with is pinned by scripts/tests/write-faults-apps.test.js, and the
// header of scripts/apps.js says what the create does and why.
//
// Pure: no Node built-in, no ambient read, no module-level mutable state. Its I/O is the operation's environment port
// (engine/contract/app-create-ports.js), each method read once here (takePorts) when a run is made: a refused request makes none.
// The SDK instances the port's throwaway workspace makes are read through the engine's own readers (pages/solution.js,
// managed/app-components.js, app-list.js), as the script read them.
const { takePorts } = require('../../support/required-ports.js');
const { APP_CREATE_PORTS } = require('../../contract/app-create-ports.js');
const { sdkWordsOf, pushFailed } = require('../../managed/push-outcome.js');
const { collectionRows, currentLayerRow, savedPageRows } = require('../../managed/app-components.js');
const { isRestrictedSolution } = require('../../managed/system-solutions.js');
const { readTargetSolution, readPageComponentType, pageComponent } = require('../pages/solution.js');
const { unescapePacName } = require('../pages/page-folder.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { genPageSubArea } = require('./genpage-subarea.js');
const { APP_UNIQUE_NAME_MAX } = require('../../contract/app-unique-name.js');
const { GUID, lower, readSavedApps, readPublishedIds, describeApp, deletedBetweenReads } = require('./app-list.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The limits of the appmodule columns (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule); the
// unique name holds less than its column says (APP_UNIQUE_NAME_MAX).
const NAME_MAX = 100;
const DESCRIPTION_MAX = 2000;
// The system's default icon web resource, the one the Power Apps documentation gives a new app (see scripts/apps.js).
const DEFAULT_APP_ICON_ID = '953b9fac-1e5e-e611-80d6-00155ded156f';
// Solution component types (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent).
const COMPONENT_TYPE_APP = 80;
const COMPONENT_TYPE_SITEMAP = 62;
const AREA_TITLE = 'Main';
const GROUP_TITLE = 'Pages';

// A decision of this script rather than a fault: it is reported as a result, with its code.
class Refusal extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * What a run that did not finish prints: { ok: false, code?, error, ...extra }. The code is the error's own (the SDK's, say) when it
 * has one, so a caller sees the SDK's words and code and never a paraphrase (a typed SDK's lost push: engine/managed/push-outcome.js sdkWordsOf).
 */
function failure(err, extra = {}) {
  const code = err && typeof err.code === 'string' ? err.code : undefined;
  return { ok: false, ...(code ? { code } : {}), error: sdkWordsOf(err, 'app'), ...extra };
}

/**
 * The unique name `pac model create` derived: the display name lower-cased, every run of characters other than a-z and 0-9 an
 * underscore, then `_` and 8 hex digits - "Account Metrics" gave `account_metrics_1a2b3c4d`. A name with nothing in it that
 * survives (all punctuation, or another script) is `app_<hex>`.
 * @param {string} name - the display name
 * @param {string} hex - 8 hex digits (the environment port's randomHex)
 * @param {number} [max] - the length it is cut to
 */
function uniqueNameOf(name, hex, max = APP_UNIQUE_NAME_MAX) {
  const room = max - hex.length - 1;
  const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, room).replace(/_+$/, '');
  return `${slug || 'app'}_${hex}`;
}

// A plain read of the platform's own collections through the SDK's Dataverse client, for what the SDK has no method for (each caller says why).
// A failed read is reported with the code the SDK reports its own reads under, CONNECTION_ERROR, whichever way it fails.
const readRows = (sdk, firstPath, what) => collectionRows(requestClientOf(sdk), firstPath, what, { code: 'CONNECTION_ERROR' });

/** The refusals that need no environment: a Refusal, or null when the input is acceptable. */
function inputRefusal(args) {
  if (!args.pageIds.length) {
    return new Refusal('PAGE_ID_REQUIRED',
      'An app needs a page in its navigation, so create needs at least one --page-id: Dataverse refuses an app whose navigation group is empty '
      + '("SiteMap needs to have a non-empty Area with a non-empty Group"). Create the first page without an app, then create the app with its id.');
  }
  const seen = new Set();
  for (const id of args.pageIds) {
    if (!GUID.test(id)) {
      return new Refusal('PAGE_ID_INVALID', `--page-id '${id}' is not a page id: expected a GUID such as 0f8fad5b-d9cb-469f-a165-70867728950e.`);
    }
    if (seen.has(id.toLowerCase())) return new Refusal('PAGE_ID_DUPLICATE', `--page-id ${id} was given more than once: a page is in an app's navigation once.`);
    seen.add(id.toLowerCase());
  }
  if (args.name.length > NAME_MAX) return new Refusal('NAME_TOO_LONG', `--name is ${args.name.length} characters; an app's name holds at most ${NAME_MAX}.`);
  if (args.description && args.description.length > DESCRIPTION_MAX) {
    return new Refusal('DESCRIPTION_TOO_LONG', `--description is ${args.description.length} characters; an app's description holds at most ${DESCRIPTION_MAX}.`);
  }
  if (args.uniqueName !== undefined && (!/^[A-Za-z0-9_]+$/.test(args.uniqueName) || args.uniqueName.length > APP_UNIQUE_NAME_MAX)) {
    return new Refusal('UNIQUE_NAME_INVALID',
      `--unique-name '${args.uniqueName}' is not an app unique name: it takes 1 to ${APP_UNIQUE_NAME_MAX} letters, digits and underscores, and nothing else.`);
  }
  return null;
}

// The unmanaged solution named `uniqueName`, as the platform spells it, is read by engine/features/pages/solution.js `readTargetSolution` - the one reading
// genpage-upload.js --solution shares - which refuses, with SOLUTION_NOT_FOUND or SOLUTION_MANAGED, before anything is written.

// The generative pages named by `ids`, as { id (lower-case), title } in the order of `ids`; a Refusal names every id that is no page.
// The SDK reads the same collection to check a sitemap's pages when the app is pushed, and refuses a missing one then, but without saying
// which - and the title of each sub-area is the page's stored name, so the rows are needed here anyway. Its `fetchArtifactList('genPage')`
// lists every page of the environment, where this asks for just the ids. The saved layer (`savedPageRows`, which says why) rather than a plain
// read, because a page saved in Maker and not yet published is a page all the same. With a pending edit the platform can answer with both layers,
// and only the authored one (componentstate 1) is current.
async function readPages(sdk, ids) {
  const wanted = ids.map((id) => id.toLowerCase());
  const rowsById = await savedPageRows(requestClientOf(sdk), wanted, { code: 'CONNECTION_ERROR' });
  const missing = wanted.filter((id) => !rowsById.has(id));
  if (missing.length) {
    throw new Refusal('PAGE_NOT_FOUND',
      `Not a generative page in this environment: ${missing.join(', ')}. --page-id takes the id of a page that exists (the page's id, not the app's).`);
  }
  // A page whose name cannot be read still shows in the navigation, under its id. A page an earlier release created through pac holds `\"` for every `"` of its name, and the entry's title is the name
  // the page was given (`unescapePacName` says why), as the build and the download read it.
  return wanted.map((id) => {
    const { name } = currentLayerRow(rowsById.get(id));
    return { id, title: (typeof name === 'string' && name) ? unescapePacName(name) : id };
  });
}

// The site maps named `uniqueName`, in either layer. An app's unique name is its site map's name (the SDK writes the two rows under one name),
// which is what makes the site map the place to look for a name an app was deleted without.
const sitemapsNamed = (sdk, uniqueName) => readRows(sdk,
  `/sitemaps/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=sitemapid,sitemapnameunique&$filter=sitemapnameunique eq ${odataFilterLiteral(uniqueName, { preserveSpelling: true })}`,
  'the site maps');

// A unique name is spent by an app (found in either layer, as a draft is) and by a SITEMAP: the two rows share it, and a sitemap that an app was
// deleted without stays behind and keeps the name - the create would then answer "The name ... is already in use by an existing site map".
// `uniqueName` is letters, digits and underscores by now (inputRefusal), so the escape in the filter is belt and braces.
async function assertUniqueNameFree(sdk, uniqueName) {
  const apps = await familiesOf(sdk).discovery.resolveArtifact('app', { uniqueName });
  if (apps && apps.length) {
    throw new Refusal('UNIQUE_NAME_TAKEN', `An app already has the unique name '${uniqueName}' (${apps[0].name}, ${apps[0].id}). Pass another --unique-name.`);
  }
  if ((await sitemapsNamed(sdk, uniqueName)).length) {
    throw new Refusal('UNIQUE_NAME_TAKEN',
      `A site map already has the name '${uniqueName}' (one an app was deleted without), and an app's unique name is its site map's name. Pass another --unique-name.`);
  }
}

// The environment's base language: the one language it is certain to have provisioned. Its answer
//   { "value": [ { "organizationid": "...", "languagecode": 1033 } ] }
// is read as the build reads it (host/entity-provision.js resolveLanguageCode); unlike the build, an answer that does not say stops the run
// before any write, because falling back to 1033 would label the navigation in a language that may not exist there.
async function readBaseLanguage(sdk) {
  const rows = await familiesOf(sdk).records.queryRecords('organization', { select: ['languagecode'], top: 1 });
  const lcid = Number(rows && rows[0] && rows[0].languagecode);
  if (!Number.isInteger(lcid) || lcid <= 0 || lcid > 65535) {
    throw new Refusal('LANGUAGE_UNREADABLE', "The environment's base language could not be read, and the navigation's titles need it. Retry; nothing was written.");
  }
  return lcid;
}

// The app the SDK creates. Its sitemap is the one host/sdk-build.js appDef writes for generative-page entries. `viewIds` are the default public views of the tables the pages read,
// which the SDK pins as components of the app in the same create (the app artifact's `components.views`); the key is left out when there are none, so an app whose pages read no
// table is made exactly as it was.
function appDefinition({ name, description, uniqueName, pages, sitemapId, viewIds = [] }) {
  return {
    name,
    uniqueName,
    description: description || '',
    iconWebResourceId: DEFAULT_APP_ICON_ID,
    // Chosen here, before the write, so the sitemap's id is known without reading it back: it joins the solution next.
    sitemapId,
    published: false,
    siteMap: {
      areas: [{
        id: 'area_0',
        title: AREA_TITLE,
        groups: [{
          id: 'group_0_0',
          title: GROUP_TITLE,
          // The one shape a page has as a sub-area (engine/features/app/genpage-subarea.js), shared with the build and the placement of a page.
          subAreas: pages.map((page, i) => genPageSubArea({ id: `sub_0_0_${i}`, title: page.title }, page.id)),
        }],
      }],
    },
    ...(viewIds.length ? { components: { views: viewIds } } : {}),
  };
}

// What a create that failed after its push began left behind, READ from the platform rather than inferred from how far the run got. The SDK rolls a
// partial app back when it can, and a rollback can be refused, left undone on purpose or lost, so neither "something was written" nor "nothing was" can
// be said from here.
//
// The rows are recognised by their IDS, never by the unique name alone: the app's, which the SDK minted before its first write and sent as the new row's key
// (so the row is at that id, or it does not exist), and the site map's, which this script chose. The name is what a retry collides on, but a row that holds it
// under another id is somebody else's - a create under the same --unique-name that got there first - and reporting it as this create's leftover would point
// a skill that offers to remove what a failed create left at another maker's app. (The SDK addresses its own rows by those ids for the same reason.) Such a
// row is reported apart, as `nameTakenBy`, and `written` is decided from this run's rows alone.
//
// The reads - the app in the saved layer and in the published one, then the site map by that name - are made in turn, and the first that fails ends them.
// A read that fails does not fail the failure (the error the caller most needs is the one the create already has): the outcome says what is still known.
// A push the SDK reported as saved (the failure is at the solution or publish stage) committed the app and its site map, so both are known to be there
// without a read, and each read that answers replaces that with what it found. `left.app` and `left.sitemap` are true, false, or null when nothing says;
// `written` is true when either is true, false when both are false, and null otherwise: no row is known to exist, and one could not be read. `appId` is only
// ever an app that is known to exist; the id the create used is offered as something to look for when a read failed, and `sitemapId` is always the one the
// script chose.
async function readLeftovers(sdk, { uniqueName, sitemapId, appId, stage }) {
  const [mineApp, mineSitemap] = [lower(appId), lower(sitemapId)];
  let saved;
  let published;
  let sitemapIds;
  let readBackError;
  try {
    saved = await readSavedApps(requestClientOf(sdk), { uniqueName });
    published = await readPublishedIds(requestClientOf(sdk), { uniqueName });
    const sitemaps = await sitemapsNamed(sdk, uniqueName);
    if (sitemaps.some((row) => !GUID.test(lower(row && row.sitemapid)))) throw new Error('the platform answered a site map with no id, so what is left cannot be told');
    sitemapIds = sitemaps.map((row) => lower(row.sitemapid));
  } catch (err) {
    readBackError = String((err && err.message) || err);
  }

  const impliedByPush = stage !== 'create' ? true : null;
  const appRows = saved && saved.get(mineApp);
  const app = appRows && published ? describeApp(mineApp, appRows, published) : undefined;
  const left = {
    // An app that reads as neither published nor changed was deleted between the two reads, and is not there (deletedBetweenReads).
    app: saved ? Boolean(appRows) && !(app && deletedBetweenReads(app)) : impliedByPush,
    sitemap: sitemapIds ? sitemapIds.includes(mineSitemap) : impliedByPush,
  };
  const otherApp = saved && [...saved.keys()].find((id) => id !== mineApp);
  const otherSitemap = sitemapIds && sitemapIds.find((id) => id !== mineSitemap);
  const nameTakenBy = { ...(otherApp ? { appId: otherApp } : {}), ...(otherSitemap ? { sitemapId: otherSitemap } : {}) };
  return {
    written: left.app === true || left.sitemap === true ? true : left.app === false && left.sitemap === false ? false : null,
    stage,
    ...(left.app === true ? { appId } : {}),
    uniqueName,
    sitemapId,
    ...(left.app === null && left.sitemap === null ? {} : { left }),
    ...(left.app === true && app ? { published: app.published, unpublishedChanges: app.unpublishedChanges } : {}),
    ...(Object.keys(nameTakenBy).length ? { nameTakenBy } : {}),
    ...(readBackError === undefined ? {} : { lookFor: { uniqueName, appId, sitemapId }, readBackError }),
  };
}

async function writeApp(sdk, args, plan, sitemapId) {
  const { solution, pageComponentType, pages, uniqueName, languageCode, pins } = plan;
  const systemSolution = isRestrictedSolution(solution.uniqueName);
  // What the run has done, for the output. `pushBegan`: the first request that can write has been sent, so something may exist, and a failure from
  // then on reads the platform back. `inSolution` is each component as its AddSolutionComponent lands - "pages" once every page has - so a failure
  // part-way says which of them is in the solution; `warnings` are the SDK's notes on the push.
  const made = { pushBegan: false, appId: undefined, inSolution: [], published: false, warnings: [] };
  // The app's publish, sent as the session's governed publish (below): the session keeps by it what it knows of a failure (owedPublish).
  let send;
  const allInSolution = () => ['app', 'sitemap', 'pages'].every((joined) => made.inSolution.includes(joined));
  // What the output says about the solution, on a success as on a failure. A system solution (Default, Active, Basic) holds every component already,
  // so nothing is added to it and `inSolution` stays empty; `systemSolution` says that is why, which an empty list alone reads as the app being left out.
  const solutionFacts = () => ({
    addedToSolution: allInSolution(),
    inSolution: [...made.inSolution],
    ...(systemSolution ? { systemSolution: true } : {}),
  });
  // The notes on the views come first (they were made before the push), then the SDK's own.
  const warningFacts = () => {
    const all = [...pins.warnings, ...made.warnings];
    return all.length ? { warnings: all } : {};
  };
  let stage = 'create';
  try {
    await sdk.initWorkspace();
    const art = await sdk.createArtifact('app', appDefinition({ name: args.name, description: args.description, uniqueName, pages, sitemapId, viewIds: pins.viewIds }));
    made.appId = art.id;
    made.pushBegan = true;
    let pushed;
    try {
      pushed = await sdk.pushArtifact('app', art.id);
    } catch (error) {
      if (require('../../support/push-facts.js').pushFactsOf(error)?.publish?.kind === 'unknown' && !require('../../transport/governed-answer.js').provedUnapplied(error)) stage = 'publish';
      throw error;
    }
    // The push's own id is the app's, as the build addresses it afterwards: the SDK moves the workspace key to the server's id when the two differ.
    made.appId = (pushed && pushed.id) || art.id;
    // Taken before the push is judged, so a failure at any stage still reports them: a failed run is the one that most needs to know that, say,
    // the System Administrator role could not be associated.
    made.warnings = [...((pushed && pushed.warnings) || [])];
    // The SDK reports some failed pushes by value; a push that was not saved is a failure here as it is to the build.
    if (pushFailed(pushed)) {
      throw Object.assign(new Error((pushed.error && pushed.error.message) || 'the push was not saved'), pushed.error && pushed.error.code ? { code: pushed.error.code } : {});
    }
    if (pushed?.publish?.kind === 'unknown') {
      stage = 'publish';
      throw Object.assign(new Error('the publish answer did not show whether it was applied', { cause: pushed.publish.error }), { code: 'publish-owed' });
    }

    stage = 'solution';
    // The call is skipped for a system solution rather than risk a refusal after the app was written.
    if (!systemSolution) {
      await sdk.addSolutionComponent({ componentId: made.appId, componentType: COMPONENT_TYPE_APP, solutionUniqueName: solution.uniqueName });
      made.inSolution.push('app');
      await sdk.addSolutionComponent({ componentId: sitemapId, componentType: COMPONENT_TYPE_SITEMAP, solutionUniqueName: solution.uniqueName });
      made.inSolution.push('sitemap');
      // The pages last, in the navigation's order: the app's add brings its sitemap, and nothing brings the pages the sitemap opens. A solution that holds the
      // app without them exports a navigation that opens pages the target environment does not have.
      for (const page of pages) await sdk.addSolutionComponent(pageComponent(page.id, pageComponentType, solution.uniqueName));
      made.inSolution.push('pages');
    }

    if (args.publish) {
      stage = 'publish';
      // A failed publish is reported by value (`publish.kind: 'failed'`), not thrown. It is sent as the session's governed publish
      // (transport/sdk-session.js GOVERNED_PUBLISH, a registered symbol): an unsuccessful answer is read once, by transport/governed-answer.js,
      // for whether it is sent again and for what owedPublish says. A session that has none (a host's) sends it as it always did.
      const governed = sdk[Symbol.for('power-platform-skills.model-apps.governed-publish')];
      send = () => sdk.publishArtifact('app', made.appId);
      const outcome = ((await (typeof governed === 'function' ? governed(send) : send())) || {}).publish || {};
      if (outcome.kind !== 'submitted' && outcome.kind !== 'verified') {
        throw outcome.error || new Error(`the publish was not accepted (${outcome.kind || 'no answer'})`);
      }
      made.published = true;
    }
    return {
      ok: true,
      appId: made.appId,
      uniqueName,
      name: args.name,
      published: made.published,
      // A draft is a saved row with no published one; a publish takes the saved row into the published layer, so none is left.
      unpublishedChanges: !made.published,
      solution: solution.uniqueName,
      ...solutionFacts(),
      sitemapId,
      languageCode,
      navigation: { area: AREA_TITLE, group: GROUP_TITLE, pages: pages.map((page) => ({ pageId: page.id, title: page.title })) },
      dataSources: pins.dataSources,
      pinnedViews: pins.viewIds,
      ...warningFacts(),
    };
  } catch (err) {
    // Before the push began - in the workspace, which only this run sees - nothing was written.
    if (!made.pushBegan) return failure(err, { written: false });
    const left = { ...(await readLeftovers(sdk, { uniqueName, sitemapId, appId: made.appId, stage })), ...solutionFacts(), ...warningFacts() };
    const owed = stage === 'publish' ? owedPublish(err, send, left) : null;
    return failure(err, owed ? { ...left, ...owed } : left);
  }
}

// The code and words of an app publish left OWED (writeApp), or null: one the SDK's connection error shows was sent to PublishXml (it
// names the request's `url`) and whose answer leaves open whether it was applied - none, a cut one, a 5xx, the customization lock's 429
// (transport/governed-answer.js leftOpen, as the build reads its own). It was not sent again, and a run again would send it again, so the create
// says so rather than pass the SDK's code on; the app exists, so the create is not the way to publish it. What is left to do is what the read-back
// (`left`: readLeftovers) shows: an app that reads published with no change pending has nothing to publish, and any other is to be published once
// it was checked; one that is not there at all is not said to be saved. The failure is said by its status and code (transport/retry-policy.js failureWords), never the service's text. A deadlock victim (SQL rolled it
// back), an answered 4xx and a failure that shows no send keep the SDK's own code and words.
function owedPublish(err, send, left) {
  const { causeChain, isConnectionError, failureWords } = require('../../transport/retry-policy.js');
  const { leftOpen, lockHeld, LOCK_ADVICE } = require('../../transport/governed-answer.js');
  const sent = causeChain(err).some((e) => e !== null && typeof e === 'object' && isConnectionError(e) && typeof e.url === 'string' && /\/PublishXml(?:[?#]|$)/.test(e.url));
  if (err?.code !== 'publish-owed' && require('../../support/push-facts.js').pushFactsOf(err)?.publish?.kind !== 'unknown' && (!sent || !leftOpen(err, send))) return null;
  const words = `the app's publish was sent and failed (${failureWords(err)})`;
  if (left.published === true && left.unpublishedChanges === false) {
    return { code: 'publish-owed', error: `${words}, and it was not sent again. The app reads published, with no change pending, so there is nothing left to publish: check the app, and do not run the create again.` };
  }
  if (left.left && left.left.app === false) {
    return { code: 'publish-owed', error: `${words}, and it was not sent again. The app was not found when it was read back: it may have been deleted since. Check whether it is there in Power Apps before you publish it or run the create again.` };
  }
  return {
    code: 'publish-owed',
    error: lockHeld(err) ? `${words}, so it may still take effect; it was not sent again. The app is saved: ${LOCK_ADVICE} Running the create again would not publish this app.`
      : `${words}, so it may still take effect; it was not sent again. The app is saved: check it once the cause is cleared, then publish it: running the create again would not publish this app.`,
  };
}

/**
 * app.create's run over its environment port (engine/contract/app-create-ports.js), its four methods read once here (takePorts):
 *   create(args) - args a request inputRefusal answered null for: { env, name, solution, pageIds, uniqueName?, description?, publish? }.
 *   Resolves with what the command line prints - a refused check and a failed read or write included. It rejects only when the run
 *   cannot begin at all (no throwaway folder, no SDK module), which the command line prints in the same shape.
 */
function appCreateRun(ports) {
  const { environment } = takePorts('appCreateRun', ports, APP_CREATE_PORTS);
  const create = (args) => environment.withThrowawaySdk(args.env, async (make) => {
    let plan;
    let writer;
    try {
      const readSdk = make();
      const solution = await readTargetSolution(readSdk, args.solution);
      // The pages join the solution with the app (writeApp), as components of the page table's own type, which the environment allocates: read here, with the
      // checks, so an environment that cannot say it refuses the create before anything is written. A system solution takes no add, so it needs no type.
      const pageComponentType = isRestrictedSolution(solution.uniqueName) ? null : await readPageComponentType(requestClientOf(readSdk));
      const pages = await readPages(readSdk, args.pageIds);
      const uniqueName = args.uniqueName !== undefined ? args.uniqueName : uniqueNameOf(args.name, environment.randomHex());
      await assertUniqueNameFree(readSdk, uniqueName);
      plan = { solution, pageComponentType, pages, uniqueName, languageCode: await readBaseLanguage(readSdk) };
      // Last of the reads: a page whose configuration cannot be read refuses the create like any other check, with nothing written.
      plan.pins = await environment.readViewPins(args.env, pages);
      // The titles are written in the language the SDK instance is made with, which is why the writer is not the instance that read. It is made
      // here, inside the guarded block, so that an instance the SDK refuses to make is a failure with nothing written, like any other read.
      writer = make({ languageCode: plan.languageCode });
    } catch (err) {
      return failure(err, { written: false });
    }
    return writeApp(writer, args, plan, environment.newId());
  });
  return Object.freeze({ create });
}

module.exports = { Refusal, failure, inputRefusal, uniqueNameOf, appDefinition, appCreateRun };
