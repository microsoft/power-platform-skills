'use strict';
// app.theme (Preview): the strict read policy for the SDK's app theme reads, as the command line takes it. The policy itself is
// engine/features/app/app-theme-reads.js (its header says what it judges and why); this binding makes its guard over Node's URL
// (themeUrlSplit below: the reads the command line always made of it) and keeps the theme run of an SDK for as long as
// that SDK lives (ambientThemeRunFor), the one piece of module state the policy has. Every other export is the policy's own,
// written out by name.
const policy = require('../../engine/features/app/app-theme-reads.js');

const {
  markThemeReadGuarded,
  isThemeReadGuarded,
  assertThemeReadGuard,
  withThemeReadScope,
  themeReadFacets,
  themeReadView,
  ambientThemeReads,
  themeRunsOver,
  THEME_BASES,
  isReadIncomplete,
  assertThemeIdentityConstraint,
  readThemeSettingIdentity,
  READ_INCOMPLETE,
  IDENTITY_UNPROVEN,
  MAX_PAGES,
  THEME_SETTING,
  HEADER_SETTING,
  KEY_ATTRIBUTES,
} = policy;
const { shareKeyProof, isHolder } = policy;

// The facts a theme read is judged by, read off the host's URL exactly as this module always read them: one `new URL(url)` of
// the URL global at the read, then its `origin`, `pathname` and `searchParams.get` of `$select` and `$filter`, in that order
// and on that URL. No other field is read: a host URL whose `href` throws or whose `search` answers '' must not change what is
// judged or how many pages are read (app-theme-reads.test.js, "Node: the guard reads only ..."). Null where the URL does not parse.
function themeUrlSplit(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  return { origin: parsed.origin, pathname: parsed.pathname, select: parsed.searchParams.get('$select'), filter: parsed.searchParams.get('$filter') };
}

const guardAppThemeReads = policy.guardThemeReadsOverSplit({ themeUrl: { split: themeUrlSplit } });

// The theme run state (engine/features/app/app-theme.js createAppThemeRun) of a build or a verify over the command line,
// kept for as long as that SDK lives - the lifetime this state has always had, when it was held in module WeakMaps keyed on
// the SDK (and the key proof on the SDK's client). It has to outlive one attempt: build-model-app.js retries a whole build
// with the same provision SDK, and a fresh run on the retry would forget the theme it left unknown (and set it again), re-read
// the setting row key (and halt the retry if that read now fails) and re-read memberships already proven. The build's own
// read-back of the theme it set goes through the same SDK, so it shares the run; the inline verify reads on a throwaway SDK
// (verify-model-app.js appTheme), so its run is its own and it proves after the apply what the apply proved.
// The key proof stays per client object, as before: wrappers of one SDK (one `.dataverse`) share it.
const ambientRuns = new WeakMap();
const provenKeyClients = new WeakSet();
function ambientThemeRunFor(sdk) {
  const { createAppThemeRun } = require('../../engine/features/app/app-theme.js');
  if (!isHolder(sdk)) return createAppThemeRun(ambientThemeReads);
  if (ambientRuns.has(sdk)) return ambientRuns.get(sdk);
  const run = createAppThemeRun(ambientThemeReads);
  // A name only: the SDK's client is the key of the shared key proof (a WeakSet entry), never called; the theme's reads go through
  // the run's own read view.
  const client = sdk.dataverse;
  if (isHolder(client)) shareKeyProof(run, client, provenKeyClients);
  ambientRuns.set(sdk, run);
  return run;
}

module.exports = {
  guardAppThemeReads,
  markThemeReadGuarded,
  isThemeReadGuarded,
  assertThemeReadGuard,
  withThemeReadScope,
  themeReadFacets,
  themeReadView,
  ambientThemeReads,
  ambientThemeRunFor,
  themeRunsOver,
  THEME_BASES,
  isReadIncomplete,
  assertThemeIdentityConstraint,
  readThemeSettingIdentity,
  READ_INCOMPLETE,
  IDENTITY_UNPROVEN,
  MAX_PAGES,
  THEME_SETTING,
  HEADER_SETTING,
  KEY_ATTRIBUTES,
};
