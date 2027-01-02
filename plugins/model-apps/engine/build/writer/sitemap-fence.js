'use strict';
// What a site map rewrite may remove, and the site map written over the live one. Moved from host/sdk-build.js unchanged.

const { adoptLiveSitemap, chromeByTargetKey, describeSitemapNotes } = require('../../features/app/sitemap-merge.js');
const { navigationName } = require('../../contract/app-navigation.js');
const { labelText, derivedPluralName } = require('../../contract/app-spec.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { normalizeFormId } = require('../../features/forms/form-lookup.js');
const { BuildHalt } = require('./common.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// --- orchestrator ----------------------------------------------------------------------
function authorizedFormRemovalEntry(map, formId, createdThisRun) {
  if (!(map instanceof Map)) return { fenced: false, authorized: null, normalizedFormId: normalizeFormId(formId) };
  const normalized = normalizeFormId(formId);
  if (map.has(normalized)) return { fenced: true, authorized: map.get(normalized), normalizedFormId: normalized };
  for (const [key, value] of map) {
    if (normalizeFormId(key) === normalized) return { fenced: true, authorized: value, normalizedFormId: normalized };
  }
  if (createdThisRun && createdThisRun.has(normalized)) return { fenced: false, authorized: null, normalizedFormId: normalized };
  return { fenced: true, authorized: new Set(), normalizedFormId: normalized };
}

function sitemapTargetsForFence(container) {
  // Use the destructive-op classifier's target vocabulary so the preflight record and the engine fence
  // cannot drift (entity:<logical>, url:<url>). Required lazily, as when the classifier lived in lib and
  // reached sdk-build through sdk-teardown; the engine classifier needs neither, so no cycle is left to avoid.
  return require('../../features/app/op-diff.js').sitemapTargets(container);
}

async function assertAuthorizedSitemapRewrite(provision, appId, nextSiteMap, authorized, phase) {
  if (!(authorized instanceof Set)) return;
  await familiesOf(provision).session.fetchArtifact('app', appId, { overwrite: true });
  const live = await familiesOf(provision).session.getArtifact('app', appId) || {};
  const want = new Set(sitemapTargetsForFence(nextSiteMap || {}));
  const dropped = sitemapTargetsForFence(live.siteMap || {}).filter((target) => !want.has(target));
  const unauthorized = dropped.filter((target) => !authorized.has(target));
  if (unauthorized.length) {
    // `retry: NEVER`: an approval fence. Only a renewed approval authorizes the removal, so running the build again would meet the same fence; the message names live URLs, which are the maker's.
    throw new BuildHalt(`refusing to rewrite the app sitemap because ${unauthorized.join(', ')} appeared after the run's approval and would be removed. Re-run to review it.`, { phase, code: 'sitemap-removal-unapproved', recoverable: true, retry: RETRY.NEVER });
  }
}

// The sitemap to write over an EXISTING app: `desired` re-attached to the live nodes it corresponds
// to, so each keeps its live id and everything the App Spec cannot describe (AB#6726727; see
// sitemap-merge.js). The live tree is the workspace copy, which the caller has just fetched - and
// the removal fence may have re-fetched with overwrite - so it is exactly what this write replaces.
// `opts.baselineSpec` is the spec last applied to, or downloaded from, this environment; with it a
// nav-entry change made in the designer since then is kept rather than reverted by a stale spec.
async function siteMapOverLive(provision, appId, desired, opts, created) {
  const live = await familiesOf(provision).session.getArtifact('app', appId) || {};
  // The LCID the SDK was constructed with - the one it reads and writes sitemap titles in.
  const lcid = opts.preResolvedLanguageCode || opts.languageCode || undefined;
  const nameOf = (entry) => navigationName(opts.baselineSpec, entry, { labelText, derivedPluralName, languageCode: lcid || opts.baselineSpec.languageCode });
  const baseChrome = opts.baselineSpec ? chromeByTargetKey(opts.baselineSpec, created, nameOf) : undefined;
  const { siteMap, notes } = adoptLiveSitemap(desired, live.siteMap, { baseChrome, lcid });
  if (typeof opts.warn === 'function') for (const line of describeSitemapNotes(notes)) opts.warn(line);
  return siteMap;
}

module.exports = { assertAuthorizedSitemapRewrite, authorizedFormRemovalEntry, siteMapOverLive };
