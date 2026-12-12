'use strict';
// The app's own artifacts beside its module: the icon, the page manifest and the site map's solution membership.
// Moved from host/sdk-build.js; the page manifest read now decodes with the engine's base64 and UTF-8 helpers, as Buffer did.

const { manifestResourceName, buildManifest, serializeManifest, parseManifestBase64 } = require('../../features/pages/manifest.js');
const { odataLit } = require('../../contract/odata.js');
const { decodeBase64 } = require('../../support/base64.js');
const { decodeUtf8, UTF8_MODES } = require('../../support/utf8.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { assertUnconfirmedWebResourceIdentity, isGoneRow, isUnconfirmedWrite, keepRowOf, keepUnconfirmedWebResource, writeOwnedWebResource } = require('./web-resource-writes.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// A simple, self-contained default app-tile icon (SVG) - a rounded square with the app's initial.
// Generated INTO the app's solution so the app never depends on an arbitrary external/managed icon
// (which fails to import into an environment where that managed solution isn't installed).
function defaultAppIconSvg(appName) {
  const letter = (String(appName || 'A').trim()[0] || 'A').toUpperCase().replace(/[<>&"']/g, '');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 44 44">` +
    `<rect width="44" height="44" rx="8" fill="#0F6CBD"/>` +
    `<text x="22" y="30" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="600" text-anchor="middle" fill="#ffffff">${letter}</text>` +
    `</svg>`;
}

// Resolve the app's tile-icon web resource id, ensuring it lives IN this solution. Uses
// spec.app.icon (a declared web resource) when set; otherwise generates a default SVG icon named
// `<appUniqueName>_icon` and adds it to the solution (idempotent - reused by name on a re-run).
// Returns the web-resource id, or undefined if it can't be resolved (the SDK then falls back).
// A generated icon an earlier run created and could not confirm the publication of is written again by id
// (writeOwnedWebResource), and is not looked up by name.
async function ensureAppIcon(spec, created, deps) {
  const { provision, sol, runner, unconfirmed } = deps;
  const findByName = async (name) => {
    const rows = await familiesOf(provision).records.queryRecords('webresource', { select: ['webresourceid'], filter: `name eq '${odataLit(name)}'`, top: 1 });
    return rows && rows[0] && rows[0].webresourceid;
  };
  if (spec.app && spec.app.icon) {
    // An explicit author icon - created this run (in webResources) or already present by name.
    return (created.webResources && created.webResources[spec.app.icon]) || (await findByName(spec.app.icon)) || undefined;
  }
  const name = `${appUniqueName(spec)}_icon`;
  const recordedId = unconfirmed.idOf(name);
  const existing = recordedId ? undefined : await findByName(name);
  if (existing) {
    created.webResources[name] = existing;
    runner.skip('app-shell', `app icon (generated) ${name} (exists \u2014 reuse)`);
    return existing;
  }
  let id;
  await runner.run('app-shell', `app icon (generated) ${name}${recordedId ? ' (written again: its publication was not confirmed)' : ''}`, async () => {
    await keepRowOf(() => writeOwnedWebResource(provision, unconfirmed, sol, { name, displayName: `${spec.app.name} Icon`, type: 'svg', content: defaultAppIconSvg(spec.app.name) }, recordedId), (row) => {
      id = row;
      created.webResources[name] = row;
    });
    return name;
  });
  return id;
}

// Read the durable page manifest (`<appUnique>_pagemanifest`). Looked up by NAME via queryRecords
// (getWebResource needs the GUID we don't have yet). content is base64; `text` is the decoded serialized
// content, used by persist's content-dedup. Returns a DISCRIMINATED shape:
//   present:false - the web resource is ABSENT (a fresh app, or never authored pages). manifest is null;
//                   the caller reconciles as "no identity" and creates pages. NOT a corrupt state.
//   present:true  - the web resource EXISTS with non-empty content. manifest is the parsed payload, OR
//                   null when the content fails to parse - a CORRUPT manifest. The caller MUST HALT
//                   fail-closed (`pages-manifest-corrupt`) rather than treat a corrupt payload as "no
//                   identity -> recreate", which would orphan the real (still-live) pages.
// An empty/whitespace content row is treated as ABSENT (present:false): there is nothing to parse and
// nothing corrupt, so it must not trigger the corrupt HALT - but we keep `id` so persist reuses the row.
async function readPageManifest(provision, appUnique) {
  const name = manifestResourceName(appUnique);
  const rows = await familiesOf(provision).records.queryRecords('webresource', { select: ['webresourceid', 'content'], filter: `name eq '${odataLit(name)}'`, top: 1 });
  const wr = rows && rows[0];
  if (!wr) return { id: undefined, manifest: null, text: undefined, present: false };
  const hasContent = typeof wr.content === 'string' && wr.content.length > 0;
  // The engine's decoders answer as Buffer.from(content, 'base64').toString('utf8') did: a lenient base64 read, then UTF-8 with
  // U+FFFD for an ill-formed sequence and a leading byte order mark kept (writer-leaves-golden.test.js pins both on malformed input).
  // The manifest is small, and parseManifestBase64 already decodes the same content this way, so a second copy costs nothing worth sparing.
  const text = hasContent ? decodeUtf8(decodeBase64(wr.content), UTF8_MODES.REPLACE) : undefined;
  return { id: wr.webresourceid, manifest: parseManifestBase64(wr.content), text, present: hasContent };
}

// Create or UPDATE the durable page manifest and (idempotently) re-assert its solution membership EVERY
// run (design section 7.3). CONTENT-DEDUP: the write is SKIPPED when the manifest already holds exactly `content`
// (== lastContent). Called immediately after EVERY page create (crash-safety) AND once at the end;
// dedup means a single-page first build issues one create + zero updates, an N-new-page first build one
// create + (N-1) updates, and a no-op final persist. Stored as type 'js' (webresourcetype 3): there is no
// 'json' web-resource kind and 'js' round-trips arbitrary text unchanged. Returns { id, content } for the
// next call. The first seven parameters are the long-standing positional signature; `solutionMembers` is an
// optional eighth that only spares the add when the solution is proven to hold the manifest already (see
// solution-membership.js). Every call goes through it, including the one that creates the manifest, which is
// why a first build that deploys pages makes the membership read.
// `unconfirmed` (the ninth) is the run's record of the web resources whose publication could not be confirmed (host/web-resource-records.js). A write
// the SDK could not confirm (WEB_RESOURCE_UNVERIFIED) is recorded and stops the step (keepUnconfirmedWebResource). The next run writes the manifest again
// whenever its PUBLISHED copy - what readPageManifest reads, and `lastContent` is - is not what the run wants, by the id that read finds or, when no plain
// read finds the row (a manifest created and never published), by the id the record holds; the name is never created again while the record holds it.
async function persistPageManifest(provision, spec, keyToId, sol, appUnique, existingId, lastContent, solutionMembers, unconfirmed) {
  const name = manifestResourceName(appUnique);
  const content = serializeManifest(buildManifest(spec, keyToId));
  const recordedId = unconfirmed.idOf(name);
  assertUnconfirmedWebResourceIdentity(name, recordedId, existingId);
  let id = existingId || recordedId;
  const addToSolution = (componentId) => ensureSolutionComponent(provision, solutionMembers, { componentId, componentType: COMPONENT_TYPE.webResource, solutionUniqueName: sol.uniqueName });
  const write = async (writeId) => {
    try {
      if (writeId) {
        await provision.updateWebResource(writeId, { content });
        return writeId;
      }
      return (await provision.createWebResource({ name, displayName: `${spec.app.name} Page Manifest`, type: 'js', content })).id;
    } catch (e) {
      if (isUnconfirmedWrite(e)) throw await keepUnconfirmedWebResource(e, { name, unconfirmed, addToSolution, comparesPublished: true });
      throw e;
    }
  };
  if (content !== lastContent) {
    try {
      id = await write(id);
    } catch (e) {
      // The row the record names, which no plain read found, is gone: the manifest is created again, as on a first build.
      if (!(recordedId && id === recordedId && isGoneRow(e))) throw e;
      unconfirmed.clear(name);
      id = await write(undefined);
    }
  }
  if (id) await addToSolution(id);
  // Written and verified now, or its published copy already holds what this run wants: either way it is confirmed.
  unconfirmed.clear(name);
  return { id, content };
}

// Add the app's sitemap (componenttype 62) to the solution. Adding the app module alone leaves the
// sitemap only in the Default solution, so the app's own solution is incomplete on export. Resolve
// it by the naming convention of SDK-created apps (the app's unique name). This additive lookup is
// not an ownership proof for a renamed or externally created sitemap. Best-effort + idempotent:
// a re-add of an already-present component is tolerated so this never fails an otherwise-good build.
async function ensureSitemapInSolution(provision, sol, appUnique, solutionMembers) {
  try {
    const rows = await familiesOf(provision).records.queryRecords('sitemap', { select: ['sitemapid'], filter: `sitemapnameunique eq '${odataLit(appUnique)}'`, top: 1 });
    const sitemapId = rows && rows[0] && rows[0].sitemapid;
    if (!sitemapId) return;
    await ensureSolutionComponent(provision, solutionMembers, { componentId: sitemapId, componentType: COMPONENT_TYPE.sitemap, solutionUniqueName: sol.uniqueName });
  } catch { /* best-effort - the app + its sitemap already exist; a component-pin hiccup must not fail the build */ }
}

module.exports = { ensureAppIcon, ensureSitemapInSolution, persistPageManifest, readPageManifest };
